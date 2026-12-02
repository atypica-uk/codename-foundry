import { mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { connect as netConnect, createServer as createNetServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { Effect, Fiber } from "effect";
import { ServerProcess } from "@opencode/server/process";
import { proxyConfigFromEnvironment, startProxy, type RunningProxy } from "./proxy.js";

/** The loopback port the agent server binds inside the container. */
export const AGENT_SERVER_PORT = 4096;

/** The loopback port the generated provider config points at. */
export const AGENT_PROXY_PORT = 4097;

/** The Unix socket the host client reaches the agent server through. */
export const SERVER_SOCKET_PATH = "/run/foundry/server.sock";

/** The Unix socket the proxy container listens on. */
export const PROXY_SOCKET_PATH = "/run/foundry/proxy.sock";

/** The sqlite database path under the agent container's tmpfs `/tmp`. */
export const DEFAULT_DATABASE_PATH = "/tmp/opencode/state.db";

/** The curated, empty global config directory baked into the image. */
export const CURATED_CONFIG_DIRECTORY = "/opt/foundry/config/curated";

/** The subset of process environment the container entrypoints read. */
export type ServerEnvironment = NodeJS.ProcessEnv;

/** A pair of relays bridging host Unix sockets and container loopback ports. */
export interface RelayPair {
  close(): Promise<void>;
}

/** Optional relay paths and ports for tests. */
export interface RelayOptions {
  serverSocket?: string;
  proxySocket?: string;
  serverPort?: number;
  proxyPort?: number;
  connectAttempts?: number;
  connectIntervalMs?: number;
}

const DEFAULT_CONNECT_ATTEMPTS = 50;
const DEFAULT_CONNECT_INTERVAL_MS = 100;

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function removeSocket(socketPath: string): void {
  try {
    unlinkSync(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function connectWithRetry(
  socketPath: string,
  attempts: number,
  intervalMs: number,
): Promise<Socket> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await new Promise<Socket>((resolve, reject) => {
        const socket = netConnect(socketPath);
        const onError = (error: Error) => {
          socket.destroy();
          reject(error);
        };
        socket.once("error", onError);
        socket.once("connect", () => {
          socket.removeListener("error", onError);
          resolve(socket);
        });
      });
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts) await wait(intervalMs);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`Cannot connect to ${socketPath}`);
}

async function connectTcpWithRetry(
  port: number,
  host: string,
  attempts: number,
  intervalMs: number,
): Promise<Socket> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await new Promise<Socket>((resolve, reject) => {
        const socket = netConnect({ port, host });
        const onError = (error: Error) => {
          socket.destroy();
          reject(error);
        };
        socket.once("error", onError);
        socket.once("connect", () => {
          socket.removeListener("error", onError);
          resolve(socket);
        });
      });
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts) await wait(intervalMs);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`Cannot connect to ${host}:${port}`);
}

function bridge(left: Socket, right: Socket): void {
  const destroyBoth = () => {
    left.destroy();
    right.destroy();
  };
  left.on("error", destroyBoth);
  right.on("error", destroyBoth);
  left.on("close", () => right.destroy());
  right.on("close", () => left.destroy());
  left.pipe(right);
  right.pipe(left);
}

function listen(server: Server, target: string | { port: number; host: string }): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    const ready = () => {
      server.removeListener("error", onError);
      resolve();
    };
    if (typeof target === "string") server.listen(target, ready);
    else server.listen(target.port, target.host, ready);
  });
}

function closeServer(server: Server, sockets: ReadonlySet<Socket>): Promise<void> {
  for (const socket of sockets) socket.destroy();
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

/**
 * Starts both agent relays: the host-facing Unix server socket forwarding to
 * `127.0.0.1:4096`, and the loopback provider port forwarding to the proxy's
 * Unix socket.
 *
 * Relays start before the agent server so the host may connect as soon as the
 * socket appears; connections retry briefly while the server boots.
 */
export async function startRelayPair(options: RelayOptions = {}): Promise<RelayPair> {
  const serverSocket = options.serverSocket ?? SERVER_SOCKET_PATH;
  const proxySocket = options.proxySocket ?? PROXY_SOCKET_PATH;
  const serverPort = options.serverPort ?? AGENT_SERVER_PORT;
  const proxyPort = options.proxyPort ?? AGENT_PROXY_PORT;
  const attempts = options.connectAttempts ?? DEFAULT_CONNECT_ATTEMPTS;
  const interval = options.connectIntervalMs ?? DEFAULT_CONNECT_INTERVAL_MS;

  mkdirSync(dirname(serverSocket), { recursive: true });
  removeSocket(serverSocket);

  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };

  const serverRelay = createNetServer((client) => {
    track(client);
    connectTcpWithRetry(serverPort, "127.0.0.1", attempts, interval).then(
      (upstream) => {
        track(upstream);
        bridge(client, upstream);
      },
      () => client.destroy(),
    );
  });
  const proxyRelay = createNetServer((client) => {
    track(client);
    connectWithRetry(proxySocket, attempts, interval).then(
      (upstream) => {
        track(upstream);
        bridge(client, upstream);
      },
      () => client.destroy(),
    );
  });

  try {
    await listen(serverRelay, serverSocket);
    await listen(proxyRelay, { port: proxyPort, host: "127.0.0.1" });
  } catch (error) {
    await closeServer(serverRelay, sockets).catch(() => undefined);
    await closeServer(proxyRelay, sockets).catch(() => undefined);
    removeSocket(serverSocket);
    throw error;
  }

  return {
    close: async () => {
      await Promise.all([
        closeServer(serverRelay, sockets).catch(() => undefined),
        closeServer(proxyRelay, sockets).catch(() => undefined),
      ]);
      removeSocket(serverSocket);
    },
  };
}

/** Resolves the server password from a mounted file or the environment. */
export function resolveServerPassword(env: ServerEnvironment = process.env): string {
  const file = env.FOUNDRY_PASSWORD_FILE;
  if (file !== undefined && file !== "") return readFileSync(file, "utf8").trim();
  const password = env.FOUNDRY_PASSWORD ?? env.OPENCODE_PASSWORD;
  if (password === undefined || password === "") {
    throw new Error("FOUNDRY_PASSWORD_FILE, FOUNDRY_PASSWORD or OPENCODE_PASSWORD is required");
  }
  return password;
}

/** Reads the generated OpenCode config content from its mount or the environment. */
export function resolveConfigContent(env: ServerEnvironment = process.env): string {
  if (env.FOUNDRY_CONFIG_CONTENT !== undefined && env.FOUNDRY_CONFIG_CONTENT !== "") {
    return env.FOUNDRY_CONFIG_CONTENT;
  }
  const file = env.FOUNDRY_CONFIG;
  if (file !== undefined && file !== "") return readFileSync(file, "utf8");
  throw new Error("FOUNDRY_CONFIG or FOUNDRY_CONFIG_CONTENT is required");
}

/**
 * Builds the `ServerProcess.start` options for the agent container.
 *
 * Project and Claude config loading stay off, the curated directory replaces
 * the global config directory, and models are never fetched from models.dev.
 */
export function createAgentServerOptions(env: ServerEnvironment = process.env) {
  return {
    password: resolveServerPassword(env),
    hostname: "127.0.0.1",
    port: AGENT_SERVER_PORT,
    database: { path: env.FOUNDRY_DB_PATH ?? DEFAULT_DATABASE_PATH },
    models: { fetch: false },
    config: {
      project: false,
      claude: false,
      directory: env.FOUNDRY_CONFIG_DIR ?? CURATED_CONFIG_DIRECTORY,
      content: resolveConfigContent(env),
    },
  };
}

function installStopHandlers(stop: (signal: NodeJS.Signals) => Promise<void>): void {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      void stop(signal);
    });
  }
}

async function runAgent(env: ServerEnvironment): Promise<void> {
  const relays = await startRelayPair();
  const options = createAgentServerOptions(env);
  mkdirSync(dirname(options.database.path), { recursive: true });
  const program = Effect.scoped(
    Effect.gen(function* () {
      const server = yield* ServerProcess.start(options);
      console.log(
        JSON.stringify({ event: "listening", address: server.address, pid: process.pid }),
      );
      yield* Effect.never;
    }),
  );
  const fiber = Effect.runFork(program as Effect.Effect<void, never, never>);
  let stopping = false;
  const stop = async (signal: NodeJS.Signals): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.error(JSON.stringify({ event: "stopping", signal }));
    try {
      await Effect.runPromise(Fiber.interrupt(fiber) as Effect.Effect<void, never, never>);
    } finally {
      await relays.close().catch(() => undefined);
      console.error(JSON.stringify({ event: "stopped" }));
      process.exit(0);
    }
  };
  installStopHandlers(stop);

  try {
    await Effect.runPromise(Fiber.join(fiber) as Effect.Effect<void, unknown, never>);
  } catch (error) {
    if (stopping) return;
    console.error(
      JSON.stringify({
        event: "failed",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    await relays.close().catch(() => undefined);
    process.exit(1);
  }
}

async function runProxy(env: ServerEnvironment): Promise<void> {
  const proxy: RunningProxy = await startProxy(proxyConfigFromEnvironment(env));
  let stopping = false;
  installStopHandlers(async (signal) => {
    if (stopping) return;
    stopping = true;
    console.error(JSON.stringify({ event: "stopping", signal }));
    await proxy.close();
    console.error(JSON.stringify({ event: "stopped" }));
    process.exit(0);
  });
  await new Promise<never>(() => undefined);
}

/** Runs the container entrypoint, switching on `FOUNDRY_ROLE` (`agent` by default). */
export async function main(env: ServerEnvironment = process.env): Promise<void> {
  const role = env.FOUNDRY_ROLE ?? "agent";
  if (role === "proxy") return runProxy(env);
  if (role !== "agent") throw new Error(`Unknown FOUNDRY_ROLE: ${role}`);
  return runAgent(env);
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && import.meta.url === pathToFileURL(entrypoint).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
