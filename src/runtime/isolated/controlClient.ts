import http from "node:http";
import net from "node:net";
import type { Socket } from "node:net";
import type { CapabilitySet } from "../capabilities";
import { FoundryError } from "../errors";
import {
  assertHostSocketPath,
  performClientHandshake,
  type HandshakeOptions,
} from "./handshake";

/** The default deadline for one host control request. */
export const DEFAULT_CONTROL_TIMEOUT_MS = 2_000;

/** The default deadline for the control handshake. */
export const DEFAULT_CONTROL_HANDSHAKE_TIMEOUT_MS = 2_000;

/** The session identifier shape accepted by the control server. */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** Construction options for a host control client. */
export interface ControlClientOptions {
  controlSocketPath: string;
  controlToken: string;
  timeoutMs?: number;
  handshakeTimeoutMs?: number;
}

/** The host surface for writing and clearing per-session capabilities. */
export interface ControlClient {
  health(signal?: AbortSignal): Promise<void>;
  setCapabilities(
    sessionID: string,
    capabilities: CapabilitySet,
    signal?: AbortSignal,
  ): Promise<void>;
  clearCapabilities(sessionID: string, signal?: AbortSignal): Promise<void>;
}

interface ControlResponse {
  status: number;
  body: string;
}

function abortError(): Error {
  return new DOMException("The operation was aborted", "AbortError");
}

function controlFailed(message: string, cause?: unknown): FoundryError {
  return new FoundryError({
    code: "RUN_FAILED",
    message,
    kind: "environment",
    ...(cause === undefined ? {} : { cause }),
  });
}

function assertSessionID(sessionID: string): void {
  if (!SESSION_ID_PATTERN.test(sessionID)) {
    throw controlFailed(`Invalid control session id: ${JSON.stringify(sessionID)}`);
  }
}

function connect(
  options: ControlClientOptions,
  signal: AbortSignal,
): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    let socket: Socket | undefined;
    let settled = false;

    const finish = (error?: Error, value?: Socket) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve(value!);
    };

    const onAbort = () => {
      socket?.destroy();
      finish(abortError());
    };

    if (signal.aborted) {
      finish(abortError());
      return;
    }

    try {
      assertHostSocketPath(options.controlSocketPath);
    } catch (error) {
      finish(controlFailed(error instanceof Error ? error.message : String(error), error));
      return;
    }

    signal.addEventListener("abort", onAbort, { once: true });

    socket = net.createConnection({ path: options.controlSocketPath });
    socket.once("error", (error) => {
      finish(controlFailed(`Control connection failed: ${error.message}`, error));
    });
    socket.once("connect", () => {
      const active = socket!;
      active.removeAllListeners("error");
      active.on("error", () => undefined);
      performClientHandshake(active, options.controlToken, undefined, {
        timeoutMs: options.handshakeTimeoutMs ?? DEFAULT_CONTROL_HANDSHAKE_TIMEOUT_MS,
      } satisfies HandshakeOptions).then((authenticated) => {
        if (!authenticated) {
          active.destroy();
          finish(controlFailed("Control handshake failed"));
          return;
        }
        finish(undefined, active);
      });
    });
  });
}

function send(
  socket: Socket,
  method: string,
  path: string,
  body: string | undefined,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<ControlResponse> {
  return new Promise<ControlResponse>((resolve, reject) => {
    const request = http.request({
      method,
      path,
      headers: {
        ...headers,
        host: "localhost",
        connection: "close",
        ...(body === undefined
          ? {}
          : {
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(body)),
            }),
      },
      createConnection: () => socket,
      signal,
    });
    request.on("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        resolve({
          status: response.statusCode ?? 500,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    request.on("error", (error) => {
      socket.destroy();
      reject(controlFailed(`Control request failed: ${error.message}`, error));
    });
    request.end(body);
  });
}

async function request(
  options: ControlClientOptions,
  method: string,
  path: string,
  body: string | undefined,
  signal?: AbortSignal,
): Promise<ControlResponse> {
  if (signal?.aborted) throw abortError();
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONTROL_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const socket = await connect(options, controller.signal);
    try {
      const response = await send(
        socket,
        method,
        path,
        body,
        { authorization: `Bearer ${options.controlToken}` },
        controller.signal,
      );
      if (response.status < 200 || response.status >= 300) {
        throw controlFailed(
          `Control request ${method} ${path} failed with status ${response.status}`,
        );
      }
      return response;
    } catch (error) {
      socket.destroy();
      throw error;
    }
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (timedOut) {
      throw controlFailed(`Control request timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Creates a host control client for one agent control socket.
 *
 * Every request asserts the socket path, completes the control-token
 * handshake, and sends `Authorization: Bearer`; requests are bounded by a short
 * timeout. `setCapabilities` accepts the run signal so an abort can surface as
 * an aborted run; callers should invoke `clearCapabilities` without the run
 * signal so clearing after an abort still gets a fresh deadline.
 */
export function createControlClient(options: ControlClientOptions): ControlClient {
  return {
    async health(signal?: AbortSignal): Promise<void> {
      await request(options, "GET", "/health", undefined, signal);
    },
    async setCapabilities(
      sessionID: string,
      capabilities: CapabilitySet,
      signal?: AbortSignal,
    ): Promise<void> {
      assertSessionID(sessionID);
      await request(
        options,
        "PUT",
        "/capabilities",
        JSON.stringify({ sessionID, capabilities }),
        signal,
      );
    },
    async clearCapabilities(sessionID: string, signal?: AbortSignal): Promise<void> {
      assertSessionID(sessionID);
      await request(
        options,
        "DELETE",
        `/capabilities?sessionID=${encodeURIComponent(sessionID)}`,
        undefined,
        signal,
      );
    },
  };
}
