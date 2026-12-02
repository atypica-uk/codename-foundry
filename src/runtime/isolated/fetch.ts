import http from "node:http";
import net from "node:net";
import { Readable } from "node:stream";
import type { Socket } from "node:net";
import {
  assertHostSocketPath,
  performClientHandshake,
  type HandshakeOptions,
} from "./handshake";

/** Construction options for a host fetch bound to one isolated server socket. */
export interface UnixFetchOptions {
  socketPath: string;
  password: string;
  handshake?: HandshakeOptions;
}

function abortError(): Error {
  return new DOMException("The operation was aborted", "AbortError");
}

async function bodyToBuffer(body: RequestInit["body"]): Promise<Buffer | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString());
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    return Buffer.from(await body.arrayBuffer());
  }
  throw new Error("Unsupported request body");
}

function connectHostSocket(options: UnixFetchOptions, signal?: AbortSignal): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    let socket: Socket | undefined;
    let settled = false;

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };

    const finish = (error?: Error, value?: Socket) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(value!);
    };

    const onAbort = () => {
      socket?.destroy();
      finish(abortError());
    };

    if (signal?.aborted) {
      finish(abortError());
      return;
    }

    try {
      assertHostSocketPath(options.socketPath);
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    signal?.addEventListener("abort", onAbort, { once: true });

    socket = net.createConnection({ path: options.socketPath });
    const onError = (error: Error) => finish(error);
    socket.once("error", onError);
    socket.once("connect", () => {
      const active = socket!;
      active.removeListener("error", onError);
      active.on("error", () => {});
      void performClientHandshake(
        active,
        options.password,
        undefined,
        options.handshake,
      ).then((ok) => {
        if (!ok) {
          active.destroy();
          finish(new Error("Host handshake failed"));
          return;
        }
        if (signal?.aborted) {
          active.destroy();
          finish(abortError());
          return;
        }
        finish(undefined, active);
      });
    });
  });
}

function toResponse(message: http.IncomingMessage, head: boolean): Response {
  const headers = new Headers();
  for (let index = 0; index < message.rawHeaders.length; index += 2) {
    headers.append(message.rawHeaders[index]!, message.rawHeaders[index + 1]!);
  }
  const status = message.statusCode ?? 500;
  const empty = head || status === 204 || status === 205 || status === 304;
  const body = empty ? null : (Readable.toWeb(message) as ReadableStream<Uint8Array>);
  return new Response(body, { status, statusText: message.statusMessage, headers });
}

/**
 * Creates a `fetch` that speaks HTTP/1.1 over one isolated Unix socket.
 *
 * Every connection asserts the socket path, performs the challenge-response
 * handshake with the server password, and only then sends request bytes. The
 * returned `Response` keeps a streaming body for SSE and chunked responses.
 */
export function createUnixFetch(options: UnixFetchOptions): typeof fetch {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request ? request.url : String(input));
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    const signal = init?.signal ?? request?.signal ?? undefined;
    if (signal?.aborted) throw abortError();

    const headers = new Headers(init?.headers ?? request?.headers);
    if (!headers.has("host")) headers.set("host", url.host);
    let body: Buffer | undefined;
    if (init?.body !== undefined) body = await bodyToBuffer(init.body);
    else if (request && method !== "GET" && method !== "HEAD") {
      body = Buffer.from(await request.arrayBuffer());
    }
    if (body !== undefined && !headers.has("content-length")) {
      headers.set("content-length", String(body.length));
    }

    const socket = await connectHostSocket(options, signal);

    return new Promise<Response>((resolve, reject) => {
      let req: http.ClientRequest;
      try {
        req = http.request({
          method,
          path: `${url.pathname}${url.search}`,
          headers: Object.fromEntries(headers.entries()),
          createConnection: () => socket,
          signal,
        });
      } catch (error) {
        socket.destroy();
        reject(error);
        return;
      }
      req.on("response", (message) => resolve(toResponse(message, method === "HEAD")));
      req.on("error", (error) => {
        socket.destroy();
        reject(error);
      });
      req.end(body);
    });
  };
}
