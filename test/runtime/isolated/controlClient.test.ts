import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_CONTROL_TIMEOUT_MS,
  createControlClient,
  type ControlClient,
} from "../../../src/runtime/isolated/controlClient";
import { FoundryError } from "../../../src/runtime/errors";
import { startControlServer, type RunningControlServer } from "../../../isolated/src/control";
import { capabilityStateDirectory } from "../../../isolated/src/capabilityState";
import { performServerHandshake } from "../../../isolated/src/handshake";

const TOKEN = "control-token-secret";
const SESSION = "ses_client_1";

interface HangingServer {
  socketPath: string;
  close(): Promise<void>;
}

let root = "";
let stateDirectory = "";
let servers: Array<RunningControlServer | HangingServer> = [];

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "foundry-control-client-"));
  stateDirectory = path.join(root, "state");
});

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  if (root !== "") rmSync(root, { recursive: true, force: true });
  root = "";
});

async function startServer(): Promise<{ client: ControlClient; socketPath: string }> {
  const socketPath = path.join(root, "control.sock");
  const server = await startControlServer({
    token: TOKEN,
    socketPath,
    stateDirectory,
  });
  servers.push(server);
  return {
    client: createControlClient({
      controlSocketPath: socketPath,
      controlToken: TOKEN,
      timeoutMs: 500,
      handshakeTimeoutMs: 500,
    }),
    socketPath,
  };
}

async function startHangingServer(): Promise<string> {
  const socketPath = path.join(root, "hanging.sock");
  const sockets = new Set<Socket>();
  const server = createNetServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    void performServerHandshake(socket, TOKEN);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  servers.push({
    socketPath,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  });
  return socketPath;
}

function expectRunFailed(error: unknown): FoundryError {
  expect(error).toBeInstanceOf(FoundryError);
  const foundry = error as FoundryError;
  expect(foundry.code).toBe("RUN_FAILED");
  expect(foundry.kind).toBe("environment");
  return foundry;
}

describe("createControlClient", () => {
  it("writes capability state over the authenticated control socket", async () => {
    const { client } = await startServer();

    await client.setCapabilities(SESSION, {
      tools: ["read"],
      paths: ["/workspace/sub"],
      allowShell: false,
    });

    const file = path.join(capabilityStateDirectory(stateDirectory), `${SESSION}.json`);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      tools: ["read"],
      paths: ["/workspace/sub"],
      allowShell: false,
    });
  });

  it("clears capability state and treats an unknown session as success", async () => {
    const { client } = await startServer();

    await client.setCapabilities(SESSION, { tools: [] });
    await client.clearCapabilities(SESSION);
    await expect(client.clearCapabilities("ses_missing")).resolves.toBeUndefined();

    expect(readdirSync(capabilityStateDirectory(stateDirectory))).toEqual([]);
  });

  it("probes health", async () => {
    const { client } = await startServer();

    await expect(client.health()).resolves.toBeUndefined();
  });

  it("rejects the wrong control token before any request", async () => {
    const { socketPath } = await startServer();
    const client = createControlClient({
      controlSocketPath: socketPath,
      controlToken: "wrong-token",
      timeoutMs: 500,
      handshakeTimeoutMs: 500,
    });

    const error = await client.health().catch((value: unknown) => value);
    expect(expectRunFailed(error).message).toContain("handshake");
  });

  it("rejects a missing control path", async () => {
    const client = createControlClient({
      controlSocketPath: path.join(root, "missing.sock"),
      controlToken: TOKEN,
      timeoutMs: 500,
    });

    const error = await client.health().catch((value: unknown) => value);
    expect(expectRunFailed(error).message).toContain("Host socket");
  });

  it("rejects a regular file at the control path", async () => {
    const file = path.join(root, "not-a-socket");
    writeFileSync(file, "regular file");
    const client = createControlClient({
      controlSocketPath: file,
      controlToken: TOKEN,
      timeoutMs: 500,
    });

    const error = await client.health().catch((value: unknown) => value);
    expect(expectRunFailed(error).message).toContain("not a socket");
  });

  it("rejects an invalid session id without connecting", async () => {
    const client = createControlClient({
      controlSocketPath: path.join(root, "missing.sock"),
      controlToken: TOKEN,
    });

    const error = await client
      .setCapabilities("../escape", { tools: [] })
      .catch((value: unknown) => value);
    expect(expectRunFailed(error).message).toContain("Invalid control session id");
  });

  it("bounds a request with a short timeout", async () => {
    const socketPath = await startHangingServer();
    const client = createControlClient({
      controlSocketPath: socketPath,
      controlToken: TOKEN,
      timeoutMs: 100,
      handshakeTimeoutMs: 100,
    });
    const started = Date.now();

    const error = await client.health().catch((value: unknown) => value);

    expect(expectRunFailed(error).message).toContain("timed out after 100ms");
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("rejects before connecting when the signal is already aborted", async () => {
    const { client } = await startServer();
    const controller = new AbortController();
    controller.abort();

    await expect(
      client.setCapabilities(SESSION, { tools: [] }, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("surfaces an abort during a set as AbortError", async () => {
    const socketPath = await startHangingServer();
    const client = createControlClient({
      controlSocketPath: socketPath,
      controlToken: TOKEN,
      timeoutMs: 5_000,
      handshakeTimeoutMs: 500,
    });
    const controller = new AbortController();
    const pending = client.setCapabilities(SESSION, { tools: [] }, controller.signal);
    setTimeout(() => controller.abort(), 50);

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("documents a short default timeout", () => {
    expect(DEFAULT_CONTROL_TIMEOUT_MS).toBeLessThanOrEqual(5_000);
  });
});
