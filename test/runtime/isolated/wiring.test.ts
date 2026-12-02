import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { performServerHandshake } from "../../../isolated/src/handshake";
import { createFoundry } from "../../../src/runtime/foundry";
import { defineAgent } from "../../../src/descriptors/agent";
import type { FoundryConfig } from "../../../src/config/config";
import { FoundryError } from "../../../src/runtime/errors";
import type { FoundryEvent, RunInput } from "../../../src/runtime/events";
import { waitForReadiness } from "../../../src/runtime/isolated/container";
import type { Executor, ReadinessClient } from "../../../src/runtime/isolated/executor";
import { createUnixFetch, type UnixFetchOptions } from "../../../src/runtime/isolated/fetch";
import { buildManifest } from "../../../src/runtime/isolated/manifest";
import type { Host } from "../../../src/runtime/runtime";

const makeMock = vi.hoisted(() => vi.fn());

vi.mock("@opencode/client", () => ({ OpenCode: { make: makeMock } }));

const policy = {
  tiers: {
    fast: { providerID: "openai", modelID: "gpt-4o" },
    balanced: { providerID: "openai", modelID: "gpt-4o" },
    powerful: { providerID: "openai", modelID: "gpt-4o" },
  },
  defaultTier: "balanced" as const,
};

const agents = [defineAgent({ id: "architect", description: "d", system: "s" })];

interface ClientOptions {
  baseUrl: string;
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
}

interface FakeClientOptions {
  failAgentListTimes?: number;
  onAgentList?: () => void;
}

function createFakeClient(options: FakeClientOptions = {}) {
  let agentListCalls = 0;
  const calls = {
    create: [] as Array<{ location: { directory: string } }>,
    modelList: [] as Array<{ location: { directory: string } }>,
    prompts: [] as string[],
    subscribed: 0,
  };

  const client = {
    session: {
      create: async (input: { location: { directory: string } }) => {
        calls.create.push(input);
        return { id: `ses_${calls.create.length}` };
      },
      prompt: async (input: { sessionID: string; text: string }) => {
        calls.prompts.push(input.text);
      },
      switchAgent: async (_input: { sessionID: string; agent: string }) => {},
      switchModel: async (_input: {
        sessionID: string;
        model: { providerID: string; id: string };
      }) => {},
      wait: async (_input: { sessionID: string }) => {},
      remove: async (_input: { sessionID: string }) => {},
    },
    agent: {
      list: async (_input: { location: { directory: string } }) => {
        agentListCalls += 1;
        options.onAgentList?.();
        if (
          options.failAgentListTimes !== undefined &&
          agentListCalls <= options.failAgentListTimes
        ) {
          throw new Error("not ready");
        }
        return { data: [{ id: "architect" }] };
      },
    },
    plugin: {
      list: async (_input: { location: { directory: string } }) => ({
        data: [{ id: "foundry.guard", state: { status: "active" as const } }],
      }),
    },
    model: {
      list: async (input: { location: { directory: string } }) => {
        calls.modelList.push(input);
        return { data: [{ providerID: "openai", modelID: "gpt-4o" }] };
      },
    },
    event: {
      subscribe: (_input?: { signal?: AbortSignal }) => {
        calls.subscribed += 1;
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: "session.execution.succeeded", data: {} };
          },
        };
      },
    },
  };

  return { client, calls };
}

interface FakeExecutorOptions {
  gate?: Promise<void>;
  waitReady?: (client: ReadinessClient) => Promise<void>;
  socketPath?: string;
  serverPassword?: string;
  controlToken?: string;
  controlSocketPath?: string;
}

function createFakeExecutor(options: FakeExecutorOptions = {}) {
  const calls = { start: 0, close: 0, waitReady: 0 };
  const base = {
    baseURL: "http://unix",
    headers: { Authorization: "Basic abc" },
    serverPassword: options.serverPassword ?? "server-password",
    controlToken: options.controlToken ?? "control-token",
    ipcDir: "/tmp/foundry-ipc",
    socketPath: options.socketPath ?? "/tmp/foundry-ipc/server.sock",
    controlSocketPath: options.controlSocketPath ?? "/tmp/foundry-ipc/control.sock",
    networkName: "foundry-test",
  };
  let closed = false;

  const executor: Executor = {
    async start() {
      if (closed) {
        throw new FoundryError({
          code: "RUNTIME_BOOT_FAILED",
          message: "Isolated executor is closed",
        });
      }
      calls.start += 1;
      if (options.gate) await options.gate;
      return {
        ...base,
        waitReady: async (client: ReadinessClient) => {
          calls.waitReady += 1;
          if (options.waitReady) {
            await options.waitReady(client);
            return;
          }
          await client.agent.list({ location: { directory: "/workspace" } });
        },
      };
    },
    async close() {
      if (closed) return;
      closed = true;
      calls.close += 1;
    },
  };

  return { executor, calls };
}

async function collect(iterable: AsyncIterable<FoundryEvent>): Promise<FoundryEvent[]> {
  const events: FoundryEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

function terminalError(events: FoundryEvent[]): FoundryError {
  const terminal = events.at(-1);
  if (terminal?.type !== "run.failed") throw new Error("expected run.failed");
  return terminal.error;
}

let options: ClientOptions[] = [];
let root: string;
let workspace: string;

function serve(client: unknown, onMake?: (input: ClientOptions) => void): void {
  makeMock.mockImplementation((input: ClientOptions) => {
    options.push(input);
    onMake?.(input);
    return client;
  });
}

interface BootInternals {
  __unixFetch?: typeof createUnixFetch;
}

type ExecutorSource = Executor | (() => Executor);

async function makeFoundry(
  source: ExecutorSource,
  overrides: Partial<FoundryConfig> = {},
  internals: BootInternals = {},
) {
  const factory = typeof source === "function" ? source : () => source;
  return createFoundry(
    {
      modelPolicy: policy,
      agents,
      runtime: {
        mode: "isolated",
        workspace,
        proxy: { credentials: { openai: "sk-test" } },
      },
      ...overrides,
    },
    { __createExecutor: factory, ...internals },
  );
}

interface HandshakeServer {
  socketPath: string;
  connections: () => number;
  close: () => Promise<void>;
}

async function startHandshakeServer(
  password: string,
  handler: http.RequestListener,
): Promise<HandshakeServer> {
  const socketPath = path.join(root, `server-${Date.now()}-${Math.random()}.sock`);
  const httpServer = http.createServer(handler);
  let connections = 0;
  const sockets: net.Socket[] = [];
  const netServer = net.createServer((socket) => {
    connections += 1;
    sockets.push(socket);
    void performServerHandshake(socket, password).then((ok) => {
      if (!ok) {
        socket.destroy();
        return;
      }
      httpServer.emit("connection", socket);
      socket.resume();
    });
  });
  await new Promise<void>((resolve, reject) => {
    netServer.once("error", reject);
    netServer.listen(socketPath, () => {
      netServer.removeListener("error", reject);
      resolve();
    });
  });
  return {
    socketPath,
    connections: () => connections,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        netServer.close(() => httpServer.close(() => resolve()));
      }),
  };
}

beforeEach(() => {
  makeMock.mockReset();
  options = [];
  root = mkdtempSync(path.join(tmpdir(), "foundry-wiring-"));
  workspace = path.join(root, "workspace");
  mkdirSync(workspace);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("createFoundry (isolated)", () => {
  it("starts one executor, builds an authenticated Unix client and waits for readiness", async () => {
    const { client } = createFakeClient();
    serve(client);
    const { executor, calls } = createFakeExecutor();
    const foundry = await makeFoundry(executor);

    const events = await collect(foundry.stream("architect", { prompt: "design", directory: workspace }));

    expect(events.at(-1)?.type).toBe("run.completed");
    expect(calls.start).toBe(1);
    expect(calls.waitReady).toBe(1);
    expect(options).toHaveLength(1);
    expect(options[0]?.baseUrl).toBe("http://unix");
    expect(options[0]?.headers).toEqual({ Authorization: "Basic abc" });
    expect(options[0]?.fetch).toBeTypeOf("function");
    expect(options[0]?.fetch).not.toBe(globalThis.fetch);
  });

  it("passes the executor socket path and password to the fetch", async () => {
    const secret = "distinct-fetch-secret-9f3a";
    const server = await startHandshakeServer(secret, (_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ data: [{ id: "architect" }] }));
    });
    const base = createFakeClient();
    let probe: typeof fetch | undefined;
    const client = {
      ...base.client,
      agent: {
        list: async () => {
          const response = await probe!("http://unix/agent");
          return response.json();
        },
      },
    };
    serve(client, (input) => {
      probe = input.fetch;
    });
    const captured: UnixFetchOptions[] = [];
    const unixFetch: typeof createUnixFetch = (input) => {
      captured.push(input);
      return createUnixFetch(input);
    };
    const { executor, calls } = createFakeExecutor({
      socketPath: server.socketPath,
      serverPassword: secret,
    });
    const foundry = await makeFoundry(executor, {}, { __unixFetch: unixFetch });

    const events = await collect(
      foundry.stream("architect", { prompt: "design", directory: workspace }),
    );

    expect(events.at(-1)?.type).toBe("run.completed");
    expect(captured).toEqual([
      { socketPath: server.socketPath, password: secret },
    ]);
    expect(server.connections()).toBe(1);
    expect(calls.close).toBe(0);
    await foundry.close();
    await server.close();
  });

  it("fails boot when the server rejects the executor password", async () => {
    const server = await startHandshakeServer("other-password", (_request, response) => {
      response.end("unexpected");
    });
    const base = createFakeClient();
    let probe: typeof fetch | undefined;
    const client = {
      ...base.client,
      agent: {
        list: async () => {
          const response = await probe!("http://unix/agent");
          return response.json();
        },
      },
    };
    serve(client, (input) => {
      probe = input.fetch;
    });
    const unixFetch: typeof createUnixFetch = (input) => createUnixFetch(input);
    const { executor, calls } = createFakeExecutor({
      socketPath: server.socketPath,
      waitReady: async (readiness) => {
        try {
          await readiness.agent.list({ location: { directory: "/workspace" } });
        } catch (error) {
          throw new FoundryError({
            code: "RUNTIME_BOOT_FAILED",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      },
    });
    const foundry = await makeFoundry(executor, {}, { __unixFetch: unixFetch });

    const events = await collect(
      foundry.stream("architect", { prompt: "design", directory: workspace }),
    );

    expect(terminalError(events).code).toBe("RUNTIME_BOOT_FAILED");
    expect(calls.close).toBe(1);
    await server.close();
  });

  it("maps client creation failures to RUNTIME_BOOT_FAILED and tears down", async () => {
    makeMock.mockImplementation(() => {
      throw new Error("client exploded");
    });
    const { executor, calls } = createFakeExecutor();
    const foundry = await makeFoundry(executor);

    const events = await collect(
      foundry.stream("architect", { prompt: "design", directory: workspace }),
    );

    expect(events.map((event) => event.type)).toEqual(["run.failed"]);
    expect(terminalError(events).code).toBe("RUNTIME_BOOT_FAILED");
    expect(terminalError(events).message).toContain("Failed to start OpenCode runtime");
    expect(calls.close).toBe(1);
  });

  it("maps a real readiness timeout to RUNTIME_BOOT_FAILED", async () => {
    const base = createFakeClient();
    const client = {
      ...base.client,
      agent: {
        list: async () => {
          throw new Error("not up");
        },
      },
    };
    serve(client);
    const manifest = buildManifest(policy, agents);
    const { executor, calls } = createFakeExecutor({
      waitReady: (readiness) => waitForReadiness(readiness, manifest, { timeoutMs: 40, intervalMs: 5 }),
    });
    const foundry = await makeFoundry(executor);

    const events = await collect(
      foundry.stream("architect", { prompt: "design", directory: workspace }),
    );

    expect(terminalError(events).code).toBe("RUNTIME_BOOT_FAILED");
    expect(terminalError(events).message).toContain("did not become ready");
    expect(calls.close).toBe(1);
  });

  it("maps the run directory for sessions and model validation", async () => {
    const subdirectory = path.join(workspace, "packages", "core");
    mkdirSync(subdirectory, { recursive: true });
    const { client, calls } = createFakeClient();
    serve(client);
    const { executor } = createFakeExecutor();
    const foundry = await makeFoundry(executor);

    const result = await foundry.run("architect", { prompt: "x", directory: subdirectory });

    expect(result.status).toBe("completed");
    expect(calls.create).toEqual([{ location: { directory: "/workspace/packages/core" } }]);
    expect(calls.modelList).toEqual([{ location: { directory: "/workspace/packages/core" } }]);
  });

  it("retries readiness and proceeds once the client is ready", async () => {
    const { client } = createFakeClient({ failAgentListTimes: 1 });
    serve(client);
    const { executor, calls } = createFakeExecutor({
      waitReady: async (readiness) => {
        for (let attempt = 0; ; attempt += 1) {
          try {
            await readiness.agent.list({ location: { directory: "/workspace" } });
            return;
          } catch (error) {
            if (attempt >= 1) throw error;
          }
        }
      },
    });
    const foundry = await makeFoundry(executor);

    const events = await collect(foundry.stream("architect", { prompt: "design", directory: workspace }));

    expect(events.at(-1)?.type).toBe("run.completed");
    expect(calls.start).toBe(1);
    expect(options).toHaveLength(1);
  });

  it("fails before run.started when readiness times out and starts a fresh executor", async () => {
    const { client, calls: clientCalls } = createFakeClient();
    serve(client);
    const created: Array<ReturnType<typeof createFakeExecutor>> = [];
    const factory = () => {
      const fake =
        created.length === 0
          ? createFakeExecutor({
              waitReady: async () => {
                throw new FoundryError({
                  code: "RUNTIME_BOOT_FAILED",
                  message: "Isolated agent did not become ready",
                });
              },
            })
          : createFakeExecutor();
      created.push(fake);
      return fake.executor;
    };
    const foundry = await makeFoundry(factory);

    const first = await collect(
      foundry.stream("architect", { prompt: "design", directory: workspace }),
    );

    expect(first.map((event) => event.type)).toEqual(["run.failed"]);
    expect(terminalError(first).code).toBe("RUNTIME_BOOT_FAILED");
    expect(clientCalls.create).toHaveLength(0);
    expect(clientCalls.prompts).toHaveLength(0);
    expect(clientCalls.subscribed).toBe(0);
    expect(options).toHaveLength(1);
    expect(created).toHaveLength(1);
    expect(created[0]!.calls.start).toBe(1);
    expect(created[0]!.calls.close).toBe(1);

    const second = await collect(
      foundry.stream("architect", { prompt: "retry", directory: workspace }),
    );

    expect(second.at(-1)?.type).toBe("run.completed");
    expect(created).toHaveLength(2);
    expect(created[0]!.executor).not.toBe(created[1]!.executor);
    expect(created[1]!.calls.start).toBe(1);
    expect(created[1]!.calls.close).toBe(0);
    expect(options).toHaveLength(2);
  });

  it("shares one start across concurrent runs", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { client } = createFakeClient();
    serve(client);
    const { executor, calls } = createFakeExecutor({ gate });
    const foundry = await makeFoundry(executor);

    const first = collect(foundry.stream("architect", { prompt: "one", directory: workspace }));
    const second = collect(foundry.stream("architect", { prompt: "two", directory: workspace }));
    release();
    const [eventsA, eventsB] = await Promise.all([first, second]);

    expect(eventsA.at(-1)?.type).toBe("run.completed");
    expect(eventsB.at(-1)?.type).toBe("run.completed");
    expect(calls.start).toBe(1);
    expect(calls.waitReady).toBe(1);
    expect(options).toHaveLength(1);
  });

  it("tears down the executor on close even though the adapted host is a no-op", async () => {
    const { client } = createFakeClient();
    serve(client);
    const { executor, calls } = createFakeExecutor();
    const foundry = await makeFoundry(executor);

    await foundry.run("architect", { prompt: "design", directory: workspace });
    await foundry.close();
    await foundry.close();

    expect(calls.close).toBe(1);
  });

  it("does not create an executor when no run started", async () => {
    const { executor, calls } = createFakeExecutor();
    const foundry = await makeFoundry(executor);

    await foundry.close();

    expect(calls.start).toBe(0);
    expect(calls.close).toBe(0);
  });

  it("awaits an in-flight boot before closing", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { client } = createFakeClient();
    serve(client);
    const { executor, calls } = createFakeExecutor({ gate });
    const foundry = await makeFoundry(executor);

    const run = collect(foundry.stream("architect", { prompt: "x", directory: workspace }));
    await new Promise((resolve) => setTimeout(resolve, 5));

    let settled = false;
    const closing = foundry.close().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(settled).toBe(false);

    release();
    await closing;
    const events = await run;

    expect(events.at(-1)?.type).toBe("run.failed");
    expect(calls.close).toBe(1);
  });

  it("allows an empty attachment list", async () => {
    const { client } = createFakeClient();
    serve(client);
    const { executor } = createFakeExecutor();
    const foundry = await makeFoundry(executor);

    const result = await foundry.run("architect", {
      prompt: "x",
      directory: workspace,
      files: [],
    });

    expect(result.status).toBe("completed");
  });

  it.each<[string, RunInput]>([
    ["a directory outside the workspace", { prompt: "x", directory: "/tmp" }],
    ["host attachments", { prompt: "x", files: [{ uri: "file:///a.md" }] }],
    ["a caller-supplied session", { prompt: "x", sessionID: "ses_host" }],
  ])("rejects %s before starting the executor", async (_label, input) => {
    const { client, calls: clientCalls } = createFakeClient();
    serve(client);
    const { executor, calls } = createFakeExecutor();
    const foundry = await makeFoundry(executor);

    const events = await collect(foundry.stream("architect", input));

    expect(events.map((event) => event.type)).toEqual(["run.failed"]);
    expect(terminalError(events).code).toBe("INVALID_DESCRIPTOR");
    expect(calls.start).toBe(0);
    expect(options).toHaveLength(0);
    expect(clientCalls.create).toHaveLength(0);
  });
});

describe("createFoundry (embedded regression)", () => {
  it("keeps using an injected host and never builds an isolated client", async () => {
    let closed = 0;
    const host: Host = {
      sessions: {
        create: async () => ({ id: "ses_embedded" }),
        prompt: async () => {},
        switchAgent: async () => {},
        switchModel: async () => {},
        wait: async () => {},
      },
      models: {
        list: async () => [{ providerID: "openai", modelID: "gpt-4o" }],
      },
      events: {
        subscribe: () => ({
          async *[Symbol.asyncIterator]() {
            yield { type: "session.execution.succeeded", data: {} };
          },
        }),
      },
      close: async () => {
        closed += 1;
      },
    };
    const foundry = await createFoundry({ modelPolicy: policy, agents }, { __host: host });

    const events = await collect(foundry.stream("architect", { prompt: "x" }));
    await foundry.close();

    expect(events.at(-1)?.type).toBe("run.completed");
    expect(makeMock).not.toHaveBeenCalled();
    expect(closed).toBe(1);
  });
});
