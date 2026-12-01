import { afterEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ResolvedIsolatedConfig } from "../../../src/runtime/isolated/config";
import {
  READINESS_INTERVAL_MS,
  READINESS_TIMEOUT_MS,
  createExecutor,
  startContainerSet,
  type ContainerRunOptions,
  type ContainerRunResult,
  type ContainerRunner,
  type ContainerSetOptions,
  type SignalSource,
} from "../../../src/runtime/isolated/container";
import type {
  AgentManifest,
  AgentManifestEntry,
} from "../../../src/runtime/isolated/manifest";
import type {
  ReadinessClient,
  ReadinessPlugin,
} from "../../../src/runtime/isolated/executor";
import { FoundryError } from "../../../src/runtime/errors";

const OWNER_PID = 4242;
const UID = 1234;
const GID = 5678;
const READY_AGENT = "architect";
const READY_MODEL = { providerID: "openai", modelID: "gpt-4o-mini" };

const workspaces: string[] = [];

function makeWorkspace(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "foundry-ws-"));
  workspaces.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of workspaces.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeResolved(overrides: Partial<ResolvedIsolatedConfig> = {}): ResolvedIsolatedConfig {
  return {
    image: "foundry/isolated:dev",
    command: "docker",
    workspace: makeWorkspace(),
    serverPassword: "server-password-secret",
    proxyToken: "proxy-token-secret",
    routes: {
      openai: {
        baseURL: "https://api.openai.com/v1",
        auth: { type: "bearer" },
        modelPaths: ["/chat/completions", "/models"],
      },
    },
    credentials: { openai: "sk-provider-secret" },
    containerName: "foundry-abc123-agent",
    proxyName: "foundry-abc123-proxy",
    networkName: "foundry-abc123",
    ...overrides,
  };
}

function makeManifest(
  agents: Record<string, Partial<AgentManifestEntry>> = {},
  models: Record<string, string[]> = { openai: [READY_MODEL.modelID] },
): AgentManifest {
  const entries: Record<string, AgentManifestEntry> = Object.create(null);
  for (const [id, overrides] of Object.entries({ [READY_AGENT]: {}, ...agents })) {
    entries[id] = {
      id,
      system: "system",
      description: "description",
      mode: "primary",
      model: { providerID: "openai", modelID: READY_MODEL.modelID },
      tools: { allow: [], deny: [] },
      permissions: [],
      ...overrides,
    };
  }
  return { agents: entries, models, deniedTools: [] };
}

function ok(overrides: Partial<ContainerRunResult> = {}): ContainerRunResult {
  return { stdout: "", stderr: "", code: 0, ...overrides };
}

function defaultResponse(args: readonly string[]): ContainerRunResult {
  if (args[0] === "run") return ok({ stdout: "container-id\n" });
  if (args[0] === "inspect") return ok({ stdout: "172.18.0.2\n" });
  if (args[0] === "port") return ok({ stdout: "127.0.0.1:49153\n" });
  return ok();
}

type Responder = (
  args: readonly string[],
) => ContainerRunResult | undefined | Promise<ContainerRunResult | undefined>;

class RecordingRunner {
  readonly calls: Array<{ args: string[]; options?: ContainerRunOptions }> = [];

  constructor(private readonly respond: Responder = () => undefined) {}

  readonly run: ContainerRunner = async (args, options) => {
    this.calls.push({
      args: [...args],
      ...(options === undefined ? {} : { options }),
    });
    return (await this.respond(args)) ?? defaultResponse(args);
  };

  runCall(name: string): { args: string[]; options?: ContainerRunOptions } {
    const call = this.calls.find((entry) => entry.args[0] === "run" && entry.args.includes(name));
    if (!call) throw new Error(`missing docker run for ${name}`);
    return call;
  }

  count(predicate: (args: readonly string[]) => boolean): number {
    return this.calls.filter((entry) => predicate(entry.args)).length;
  }
}

function valuesAfter(args: readonly string[], flag: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < args.length - 1; index += 1) {
    if (args[index] === flag) values.push(args[index + 1]!);
  }
  return values;
}

function valueAfter(args: readonly string[], flag: string): string {
  const value = valuesAfter(args, flag)[0];
  if (value === undefined) throw new Error(`missing ${flag}`);
  return value;
}

function mountSource(args: readonly string[], destination: string): string {
  const mount = valuesAfter(args, "--mount").find((value) =>
    value.split(",").includes(`destination=${destination}`),
  );
  if (!mount) throw new Error(`missing mount ${destination}`);
  const source = mount.split(",").find((part) => part.startsWith("source="));
  if (!source) throw new Error(`missing mount source ${destination}`);
  return source.slice("source=".length);
}

const inertSignals: SignalSource = {
  on: () => () => undefined,
};

class FakeSignals implements SignalSource {
  private readonly listeners = new Map<NodeJS.Signals, Set<() => void | Promise<void>>>();

  on(signal: NodeJS.Signals, listener: () => void | Promise<void>): () => void {
    const set = this.listeners.get(signal) ?? new Set();
    set.add(listener);
    this.listeners.set(signal, set);
    return () => {
      set.delete(listener);
    };
  }

  async emit(signal: NodeJS.Signals): Promise<void> {
    for (const listener of [...(this.listeners.get(signal) ?? [])]) await listener();
  }

  count(): number {
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }
}

function options(
  runner: ContainerRunner,
  overrides: Partial<ContainerSetOptions> = {},
): ContainerSetOptions {
  return {
    runner,
    ownerPID: OWNER_PID,
    uid: UID,
    gid: GID,
    signals: inertSignals,
    ...overrides,
  };
}

function makeClient(
  overrides: {
    agents?: ReadinessClient["agent"]["list"];
    plugins?: ReadinessClient["plugin"]["list"];
    models?: ReadinessClient["model"]["list"];
  } = {},
): ReadinessClient {
  return {
    agent: {
      list: overrides.agents ?? (async () => [{ id: READY_AGENT }]),
    },
    plugin: {
      list:
        overrides.plugins ??
        (async () => [{ id: "foundry.guard", state: { status: "active" } }]),
    },
    model: {
      list: overrides.models ?? (async () => [READY_MODEL]),
    },
  };
}

function fastReadiness(clock: { value: number }) {
  return {
    intervalMs: 1,
    timeoutMs: 4,
    now: () => clock.value,
    sleep: async (milliseconds: number) => {
      clock.value += milliseconds;
    },
  };
}

describe("startContainerSet", () => {
  it("creates the network, proxy, egress attachment and agent with exact arguments", async () => {
    const runner = new RecordingRunner();
    const resolved = makeResolved();
    const manifest = makeManifest();
    const configContent = '{"providers":{}}';

    const container = await startContainerSet(
      resolved,
      manifest,
      configContent,
      options(runner.run),
    );

    expect(runner.calls[0]!.args).toEqual(["image", "inspect", resolved.image]);
    expect(runner.calls[1]!.args).toEqual([
      "network",
      "create",
      "--driver",
      "bridge",
      "--internal",
      "--label",
      "foundry.instance=abc123",
      "--label",
      `foundry.owner=${OWNER_PID}`,
      "foundry-abc123",
    ]);

    const proxy = runner.runCall(resolved.proxyName);
    const envFile = valueAfter(proxy.args, "--env-file");
    expect(proxy.args).toEqual([
      "run",
      "-d",
      "--name",
      resolved.proxyName,
      "--label",
      "foundry.instance=abc123",
      "--label",
      `foundry.owner=${OWNER_PID}`,
      "--network",
      resolved.networkName,
      "--network-alias",
      "proxy",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--env-file",
      envFile,
      resolved.image,
    ]);

    expect(runner.calls[3]!.args).toEqual(["network", "connect", "bridge", resolved.proxyName]);
    expect(runner.calls[4]!.args).toEqual([
      "inspect",
      "--format",
      `{{(index .NetworkSettings.Networks "foundry-abc123").IPAddress}}`,
      resolved.proxyName,
    ]);

    const agent = runner.runCall(resolved.containerName);
    const configFile = mountSource(agent.args, "/opt/foundry/config/opencode.json");
    const curatedDir = mountSource(agent.args, "/opt/foundry/config/curated");
    const passwordFile = mountSource(agent.args, "/opt/foundry/secrets/server-password");
    expect(agent.args).toEqual([
      "run",
      "-d",
      "--name",
      resolved.containerName,
      "--label",
      "foundry.instance=abc123",
      "--label",
      `foundry.owner=${OWNER_PID}`,
      "--network",
      resolved.networkName,
      "--add-host",
      "proxy:172.18.0.2",
      "--dns",
      "0.0.0.0",
      "-p",
      "127.0.0.1::4096",
      "--user",
      `${UID}:${GID}`,
      "--read-only",
      "--tmpfs",
      "/tmp:rw,noexec,nosuid,size=256m",
      "--tmpfs",
      "/home/foundry:rw,noexec,nosuid,size=64m",
      "--tmpfs",
      "/home/foundry/.cache:rw,noexec,nosuid,size=64m",
      "--tmpfs",
      "/home/foundry/.config:rw,noexec,nosuid,size=16m",
      "--tmpfs",
      "/home/foundry/.local/share:rw,noexec,nosuid,size=64m",
      "--tmpfs",
      "/home/foundry/.local/state:rw,noexec,nosuid,size=16m",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--mount",
      `type=bind,source=${resolved.workspace},destination=/workspace`,
      "--mount",
      `type=bind,source=${configFile},destination=/opt/foundry/config/opencode.json,readonly`,
      "--mount",
      `type=bind,source=${curatedDir},destination=/opt/foundry/config/curated,readonly`,
      "--mount",
      `type=bind,source=${passwordFile},destination=/opt/foundry/secrets/server-password,readonly`,
      "-e",
      "FOUNDRY_ROLE=agent",
      "-e",
      "FOUNDRY_CONFIG=/opt/foundry/config/opencode.json",
      "-e",
      "FOUNDRY_CONFIG_DIR=/opt/foundry/config/curated",
      "-e",
      "FOUNDRY_PASSWORD_FILE=/opt/foundry/secrets/server-password",
      "-e",
      "HOME=/home/foundry",
      "-e",
      "XDG_CONFIG_HOME=/home/foundry/.config",
      "-e",
      "XDG_DATA_HOME=/home/foundry/.local/share",
      "-e",
      "XDG_CACHE_HOME=/home/foundry/.cache",
      "-e",
      "XDG_STATE_HOME=/home/foundry/.local/state",
      resolved.image,
    ]);

    expect(runner.calls[6]!.args).toEqual([
      "port",
      resolved.containerName,
      "4096",
    ]);
    expect(container.baseURL).toBe("http://127.0.0.1:49153");
    expect(container.headers).toEqual({
      Authorization: `Basic ${Buffer.from(`opencode:${resolved.serverPassword}`).toString("base64")}`,
    });

    await container.close();
  });

  it("writes a mode-0600 proxy env-file with credentials and no secrets in argv or agent env", async () => {
    const runner = new RecordingRunner();
    const resolved = makeResolved();
    const configContent = '{"generated":true}';

    const container = await startContainerSet(
      resolved,
      makeManifest(),
      configContent,
      options(runner.run),
    );

    const proxy = runner.runCall(resolved.proxyName);
    const envFile = valueAfter(proxy.args, "--env-file");
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    const envLines = Object.fromEntries(
      readFileSync(envFile, "utf8")
        .trim()
        .split("\n")
        .map((line) => {
          const separator = line.indexOf("=");
          return [line.slice(0, separator), line.slice(separator + 1)];
        }),
    );
    expect(envLines.FOUNDRY_ROLE).toBe("proxy");
    expect(envLines.FOUNDRY_PROXY_TOKEN).toBe(resolved.proxyToken);
    expect(JSON.parse(envLines.FOUNDRY_ROUTES!)).toEqual(resolved.routes);
    expect(JSON.parse(envLines.FOUNDRY_CREDENTIALS!)).toEqual(resolved.credentials);

    const agent = runner.runCall(resolved.containerName);
    const configFile = mountSource(agent.args, "/opt/foundry/config/opencode.json");
    const passwordFile = mountSource(agent.args, "/opt/foundry/secrets/server-password");
    const curatedDir = mountSource(agent.args, "/opt/foundry/config/curated");

    expect(readFileSync(configFile, "utf8")).toBe(configContent);
    expect(statSync(configFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(passwordFile, "utf8")).toBe(resolved.serverPassword);
    expect(statSync(passwordFile).mode & 0o777).toBe(0o600);
    expect(statSync(curatedDir).isDirectory()).toBe(true);

    const agentArgs = agent.args.join(" ");
    const proxyArgs = proxy.args.join(" ");
    expect(agentArgs).not.toContain("sk-provider-secret");
    expect(agentArgs).not.toContain("server-password-secret");
    expect(agentArgs).not.toContain("--env-file");
    expect(agentArgs).not.toContain("OPENAI_API_KEY");
    expect(proxyArgs).not.toContain("sk-provider-secret");
    expect(proxyArgs).not.toContain("FOUNDRY_PROXY_TOKEN=");

    expect(valuesAfter(agent.args, "-e")).toEqual([
      "FOUNDRY_ROLE=agent",
      "FOUNDRY_CONFIG=/opt/foundry/config/opencode.json",
      "FOUNDRY_CONFIG_DIR=/opt/foundry/config/curated",
      "FOUNDRY_PASSWORD_FILE=/opt/foundry/secrets/server-password",
      "HOME=/home/foundry",
      "XDG_CONFIG_HOME=/home/foundry/.config",
      "XDG_DATA_HOME=/home/foundry/.local/share",
      "XDG_CACHE_HOME=/home/foundry/.cache",
      "XDG_STATE_HOME=/home/foundry/.local/state",
    ]);

    for (const call of runner.calls) {
      expect(call.options).toBeUndefined();
    }

    await container.close();
  });

  it("discovers the agent host port from docker port output", async () => {
    const runner = new RecordingRunner((args) =>
      args[0] === "port" ? ok({ stdout: "127.0.0.1:61234\n" }) : undefined,
    );
    const container = await startContainerSet(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run),
    );
    expect(container.baseURL).toBe("http://127.0.0.1:61234");
    await container.close();
  });

  it.each([
    ["empty", ""],
    ["missing port", "127.0.0.1:"],
    ["not a number", "127.0.0.1:http"],
    ["not loopback", "0.0.0.0:49153"],
    ["outside range", "127.0.0.1:99999"],
    ["garbage", "not-a-port-mapping"],
  ])("fails boot on %s port output and tears down", async (_label, stdout) => {
    const runner = new RecordingRunner((args) =>
      args[0] === "port" ? ok({ stdout }) : undefined,
    );
    const resolved = makeResolved();

    await expect(
      startContainerSet(resolved, makeManifest(), "{}", options(runner.run)),
    ).rejects.toMatchObject({ code: "RUNTIME_BOOT_FAILED" });

    expect(runner.count((args) => args[0] === "rm")).toBe(2);
    expect(runner.count((args) => args[0] === "network" && args[1] === "rm")).toBe(1);
  });

  it("fails with build instructions when the image is not local and never pulls it", async () => {
    const runner = new RecordingRunner((args) =>
      args[0] === "image" && args[1] === "inspect"
        ? ok({ code: 1, stderr: "No such image" })
        : undefined,
    );
    const resolved = makeResolved();

    await expect(
      startContainerSet(resolved, makeManifest(), "{}", options(runner.run)),
    ).rejects.toMatchObject({
      code: "RUNTIME_BOOT_FAILED",
      message: expect.stringContaining("mise run isolated-image"),
    });

    expect(runner.count((args) => args[0] === "network" && args[1] === "create")).toBe(0);
    expect(runner.count((args) => args[0] === "run")).toBe(0);
  });

  it("tears down partial startup when network creation fails", async () => {
    const runner = new RecordingRunner((args) =>
      args[0] === "network" && args[1] === "create"
        ? ok({ code: 1, stderr: "network boom" })
        : undefined,
    );
    const resolved = makeResolved();

    await expect(
      startContainerSet(resolved, makeManifest(), "{}", options(runner.run)),
    ).rejects.toMatchObject({ code: "RUNTIME_BOOT_FAILED" });

    expect(runner.count((args) => args[0] === "run")).toBe(0);
    expect(runner.count((args) => args[0] === "rm")).toBe(2);
    expect(runner.count((args) => args[0] === "network" && args[1] === "rm")).toBe(1);
  });

  it("tears down partial startup when the proxy fails to start", async () => {
    const runner = new RecordingRunner((args) =>
      args[0] === "run" && args.includes("foundry-abc123-proxy")
        ? ok({ code: 1, stderr: "proxy boom" })
        : undefined,
    );
    const resolved = makeResolved();

    await expect(
      startContainerSet(resolved, makeManifest(), "{}", options(runner.run)),
    ).rejects.toMatchObject({ code: "RUNTIME_BOOT_FAILED" });

    expect(runner.count((args) => args[0] === "run")).toBe(1);
    expect(runner.count((args) => args[0] === "rm")).toBe(2);
    expect(runner.count((args) => args[0] === "network" && args[1] === "rm")).toBe(1);
  });

  it("tears down when the proxy cannot be attached to the default bridge", async () => {
    const runner = new RecordingRunner((args) =>
      args[0] === "network" && args[1] === "connect"
        ? ok({ code: 1, stderr: "connect boom" })
        : undefined,
    );
    const resolved = makeResolved();

    await expect(
      startContainerSet(resolved, makeManifest(), "{}", options(runner.run)),
    ).rejects.toMatchObject({ code: "RUNTIME_BOOT_FAILED" });

    expect(runner.count((args) => args[0] === "run")).toBe(1);
    expect(runner.count((args) => args[0] === "rm")).toBe(2);
    expect(runner.count((args) => args[0] === "network" && args[1] === "rm")).toBe(1);
  });

  it("tears down when the agent fails to start", async () => {
    const runner = new RecordingRunner((args) =>
      args[0] === "run" && args.includes("foundry-abc123-agent")
        ? ok({ code: 1, stderr: "agent boom" })
        : undefined,
    );
    const resolved = makeResolved();

    await expect(
      startContainerSet(resolved, makeManifest(), "{}", options(runner.run)),
    ).rejects.toMatchObject({ code: "RUNTIME_BOOT_FAILED" });

    expect(runner.count((args) => args[0] === "run")).toBe(2);
    expect(runner.count((args) => args[0] === "rm")).toBe(2);
    expect(runner.count((args) => args[0] === "network" && args[1] === "rm")).toBe(1);
  });

  it("times out a wedged CLI call with RUNTIME_BOOT_FAILED", async () => {
    const runner: ContainerRunner = () => new Promise(() => undefined);
    const started = Date.now();

    await expect(
      startContainerSet(
        makeResolved(),
        makeManifest(),
        "{}",
        options(runner, { commandTimeoutMs: 20 }),
      ),
    ).rejects.toMatchObject({
      code: "RUNTIME_BOOT_FAILED",
      message: expect.stringContaining("timed out after 20ms"),
    });

    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("wraps runner rejections as RUNTIME_BOOT_FAILED", async () => {
    const runner: ContainerRunner = async () => {
      throw new Error("spawn failed");
    };

    await expect(
      startContainerSet(makeResolved(), makeManifest(), "{}", options(runner)),
    ).rejects.toMatchObject({
      code: "RUNTIME_BOOT_FAILED",
      message: expect.stringContaining("spawn failed"),
    });
  });

  it("fails boot when the proxy IP cannot be inspected", async () => {
    const runner = new RecordingRunner((args) =>
      args[0] === "inspect" ? ok({ stdout: "" }) : undefined,
    );
    await expect(
      startContainerSet(makeResolved(), makeManifest(), "{}", options(runner.run)),
    ).rejects.toMatchObject({ code: "RUNTIME_BOOT_FAILED" });
    expect(runner.count((args) => args[0] === "run")).toBe(1);
  });

  it("close removes the agent, proxy and network, and deletes runtime files", async () => {
    const runner = new RecordingRunner();
    const resolved = makeResolved();
    const container = await startContainerSet(
      resolved,
      makeManifest(),
      "{}",
      options(runner.run),
    );
    const agent = runner.runCall(resolved.containerName);
    const proxy = runner.runCall(resolved.proxyName);
    const configFile = mountSource(agent.args, "/opt/foundry/config/opencode.json");
    const envFile = valueAfter(proxy.args, "--env-file");

    await container.close();

    const tail = runner.calls.slice(-3).map((call) => call.args);
    expect(tail).toEqual([
      ["rm", "-f", resolved.containerName],
      ["rm", "-f", resolved.proxyName],
      ["network", "rm", resolved.networkName],
    ]);
    expect(existsSync(configFile)).toBe(false);
    expect(existsSync(envFile)).toBe(false);
    expect(existsSync(path.dirname(configFile))).toBe(false);
  });

  it("close removes runtime files even when container removal fails", async () => {
    const runner = new RecordingRunner((args) =>
      args[0] === "rm" || (args[0] === "network" && args[1] === "rm")
        ? ok({ code: 1, stderr: "already gone" })
        : undefined,
    );
    const resolved = makeResolved();
    const container = await startContainerSet(
      resolved,
      makeManifest(),
      "{}",
      options(runner.run),
    );
    const agent = runner.runCall(resolved.containerName);
    const configFile = mountSource(agent.args, "/opt/foundry/config/opencode.json");

    await expect(container.close()).resolves.toBeUndefined();
    expect(existsSync(configFile)).toBe(false);
  });

  it("close is idempotent and shares one teardown", async () => {
    const runner = new RecordingRunner();
    const resolved = makeResolved();
    const container = await startContainerSet(
      resolved,
      makeManifest(),
      "{}",
      options(runner.run),
    );

    const first = container.close();
    const second = container.close();
    expect(first).toBe(second);
    await Promise.all([first, second]);
    await container.close();

    expect(runner.count((args) => args[0] === "rm")).toBe(2);
    expect(runner.count((args) => args[0] === "network" && args[1] === "rm")).toBe(1);
  });

  it("tears down when a signal arrives during startup", async () => {
    const signals = new FakeSignals();
    let signalPromise: Promise<void> | undefined;
    const runner = new RecordingRunner((args) => {
      if (args[0] === "network" && args[1] === "create") {
        signalPromise = signals.emit("SIGTERM");
      }
      return undefined;
    });
    const resolved = makeResolved();

    const container = await startContainerSet(
      resolved,
      makeManifest(),
      "{}",
      options(runner.run, { signals }),
    );
    await signalPromise;

    expect(runner.count((args) => args[0] === "rm")).toBe(2);
    expect(runner.count((args) => args[0] === "network" && args[1] === "rm")).toBe(1);
    await container.close();
  });

  it("tears down when a signal arrives after startup", async () => {
    const runner = new RecordingRunner();
    const signals = new FakeSignals();
    const resolved = makeResolved();
    const container = await startContainerSet(
      resolved,
      makeManifest(),
      "{}",
      options(runner.run, { signals }),
    );

    expect(signals.count()).toBe(2);
    await signals.emit("SIGTERM");

    expect(runner.count((args) => args[0] === "rm")).toBe(2);
    expect(runner.count((args) => args[0] === "network" && args[1] === "rm")).toBe(1);
    expect(signals.count()).toBe(0);

    await container.close();
    expect(runner.count((args) => args[0] === "rm")).toBe(2);
  });
});

describe("waitForReadiness", () => {
  it("resolves when the guard is active, agents exist and every model is listed", async () => {
    const runner = new RecordingRunner();
    const calls: string[] = [];
    const client = makeClient({
      agents: async (input) => {
        calls.push(input.location.directory);
        return [{ id: READY_AGENT }];
      },
    });
    const container = await startContainerSet(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run),
    );

    await container.waitReady(client);
    expect(calls).toEqual(["/workspace"]);
    await container.close();
  });

  it("accepts a data envelope and retries until every check passes", async () => {
    const runner = new RecordingRunner();
    const clock = { value: 0 };
    let probes = 0;
    const client = makeClient({
      agents: async () => ({ data: [{ id: READY_AGENT }] }),
      plugins: async () => ({ data: [{ id: "foundry.guard", state: { status: "active" } }] }),
      models: async () => {
        probes += 1;
        return { data: probes >= 3 ? [READY_MODEL] : [] };
      },
    });
    const container = await startContainerSet(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run, { readiness: fastReadiness(clock) }),
    );

    await expect(container.waitReady(client)).resolves.toBeUndefined();
    expect(probes).toBe(3);
    await container.close();
  });

  it("retries through request errors until the server answers", async () => {
    const runner = new RecordingRunner();
    const clock = { value: 0 };
    let attempts = 0;
    const client = makeClient({
      models: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error("connection refused");
        return [READY_MODEL];
      },
    });
    const container = await startContainerSet(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run, { readiness: fastReadiness(clock) }),
    );

    await expect(container.waitReady(client)).resolves.toBeUndefined();
    expect(attempts).toBe(3);
    await container.close();
  });

  it("reports malformed agent and model payloads as RUNTIME_BOOT_FAILED", async () => {
    const runner = new RecordingRunner();
    const clock = { value: 0 };
    const agentsContainer = await startContainerSet(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run, { readiness: fastReadiness(clock) }),
    );
    const agentsClient = makeClient({
      agents: (async () => ({ data: null })) as unknown as ReadinessClient["agent"]["list"],
    });

    await expect(agentsContainer.waitReady(agentsClient)).rejects.toMatchObject({
      code: "RUNTIME_BOOT_FAILED",
      message: expect.stringContaining("readiness request failed:"),
    });

    const modelsClock = { value: 0 };
    const modelsContainer = await startContainerSet(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run, { readiness: fastReadiness(modelsClock) }),
    );
    const modelsClient = makeClient({
      models: (async () => ({ data: null })) as unknown as ReadinessClient["model"]["list"],
    });

    await expect(modelsContainer.waitReady(modelsClient)).rejects.toMatchObject({
      code: "RUNTIME_BOOT_FAILED",
      message: expect.stringContaining("readiness request failed:"),
    });
  });

  it("reports a guard plugin without state as RUNTIME_BOOT_FAILED", async () => {
    const runner = new RecordingRunner();
    const clock = { value: 0 };
    const container = await startContainerSet(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run, { readiness: fastReadiness(clock) }),
    );
    const client = makeClient({
      plugins: (async () =>
        [{ id: "foundry.guard" }]) as unknown as ReadinessClient["plugin"]["list"],
    });

    await expect(container.waitReady(client)).rejects.toMatchObject({
      code: "RUNTIME_BOOT_FAILED",
      message: expect.stringContaining("readiness request failed:"),
    });
  });

  it("keeps the last real failure when later requests time out", async () => {
    const runner = new RecordingRunner();
    const clock = { value: 0 };
    let probes = 0;
    const client = makeClient({
      models: () => {
        probes += 1;
        if (probes === 1) return Promise.resolve([]);
        return new Promise<never>(() => undefined);
      },
    });
    const container = await startContainerSet(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run, { readiness: fastReadiness(clock) }),
    );

    await expect(container.waitReady(client)).rejects.toMatchObject({
      code: "RUNTIME_BOOT_FAILED",
      message: expect.stringMatching(/model openai\/gpt-4o-mini.*readiness request timed out/),
    });
  });

  it("times out when a readiness request never resolves and tears down", async () => {
    const runner = new RecordingRunner();
    const clock = { value: 0 };
    const container = await startContainerSet(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run, { readiness: fastReadiness(clock) }),
    );
    const client = makeClient({
      models: () => new Promise<never>(() => undefined),
    });

    await expect(container.waitReady(client)).rejects.toMatchObject({
      code: "RUNTIME_BOOT_FAILED",
      message: expect.stringContaining("timed out"),
    });
    expect(runner.count((args) => args[0] === "rm")).toBe(2);
  });

  it("fails with RUNTIME_BOOT_FAILED and tears down when the guard is not active", async () => {
    const runner = new RecordingRunner();
    const clock = { value: 0 };
    const resolved = makeResolved();
    const client = makeClient({
      plugins: async () => [{ id: "foundry.guard", state: { status: "failed" } }],
    });
    const container = await startContainerSet(
      resolved,
      makeManifest(),
      "{}",
      options(runner.run, { readiness: fastReadiness(clock) }),
    );

    await expect(container.waitReady(client)).rejects.toMatchObject({
      code: "RUNTIME_BOOT_FAILED",
    });
    expect(runner.count((args) => args[0] === "rm")).toBe(2);
    expect(runner.count((args) => args[0] === "network" && args[1] === "rm")).toBe(1);
  });

  it("fails when a configured agent is missing", async () => {
    const runner = new RecordingRunner();
    const clock = { value: 0 };
    const container = await startContainerSet(
      makeResolved(),
      makeManifest({ reviewer: {} }),
      "{}",
      options(runner.run, { readiness: fastReadiness(clock) }),
    );

    await expect(
      container.waitReady(makeClient({ agents: async () => [{ id: READY_AGENT }] })),
    ).rejects.toMatchObject({ code: "RUNTIME_BOOT_FAILED" });
  });

  it("fails when a configured model is missing", async () => {
    const runner = new RecordingRunner();
    const clock = { value: 0 };
    const container = await startContainerSet(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run, { readiness: fastReadiness(clock) }),
    );

    await expect(
      container.waitReady(makeClient({ models: async () => [] })),
    ).rejects.toMatchObject({ code: "RUNTIME_BOOT_FAILED" });
  });

  it("fails when no guard plugin is listed", async () => {
    const runner = new RecordingRunner();
    const clock = { value: 0 };
    const container = await startContainerSet(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run, { readiness: fastReadiness(clock) }),
    );

    await expect(
      container.waitReady(makeClient({ plugins: async () => [] })),
    ).rejects.toMatchObject({ code: "RUNTIME_BOOT_FAILED" });
  });

  it("never treats an id-less active plugin as guard readiness", async () => {
    const runner = new RecordingRunner();
    const clock = { value: 0 };
    const container = await startContainerSet(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run, { readiness: fastReadiness(clock) }),
    );

    await expect(
      container.waitReady(
        makeClient({ plugins: async () => [{ state: { status: "active" } }] }),
      ),
    ).rejects.toMatchObject({ code: "RUNTIME_BOOT_FAILED" });
  });

  it("never treats a non-guard active plugin as guard readiness", async () => {
    const runner = new RecordingRunner();
    const clock = { value: 0 };
    const plugins: ReadinessPlugin[] = [
      { id: "unrelated", state: { status: "active" } },
      { id: "foundry.guard", state: { status: "failed" } },
    ];
    const container = await startContainerSet(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run, { readiness: fastReadiness(clock) }),
    );

    await expect(
      container.waitReady(makeClient({ plugins: async () => plugins })),
    ).rejects.toMatchObject({ code: "RUNTIME_BOOT_FAILED" });
  });

  it("uses a 100 ms interval and 10 s timeout by default", () => {
    expect(READINESS_INTERVAL_MS).toBe(100);
    expect(READINESS_TIMEOUT_MS).toBe(10_000);
  });
});

describe("createExecutor", () => {
  it("single-flights concurrent starts over one container set", async () => {
    const runner = new RecordingRunner();
    const resolved = makeResolved();
    const executor = createExecutor(
      resolved,
      makeManifest(),
      "{}",
      options(runner.run),
    );

    const [first, second] = await Promise.all([executor.start(), executor.start()]);

    expect(first.baseURL).toBe(second.baseURL);
    expect(runner.count((args) => args[0] === "network" && args[1] === "create")).toBe(1);
    expect(runner.count((args) => args[0] === "run")).toBe(2);
    expect(runner.count((args) => args[0] === "port")).toBe(1);

    const third = await executor.start();
    expect(third.baseURL).toBe(first.baseURL);
    expect(runner.count((args) => args[0] === "network" && args[1] === "create")).toBe(1);

    await executor.close();
    await executor.close();
    expect(runner.count((args) => args[0] === "rm")).toBe(2);
  });

  it("single-flights a failed start and allows a retry", async () => {
    let portCalls = 0;
    const runner = new RecordingRunner((args) => {
      if (args[0] === "port") {
        portCalls += 1;
        return portCalls === 1 ? ok({ code: 1, stderr: "not ready" }) : undefined;
      }
      return undefined;
    });
    const executor = createExecutor(makeResolved(), makeManifest(), "{}", options(runner.run));

    const [first, second] = await Promise.allSettled([executor.start(), executor.start()]);
    expect(first.status).toBe("rejected");
    expect(second.status).toBe("rejected");
    expect(runner.count((args) => args[0] === "network" && args[1] === "create")).toBe(1);

    const retried = await executor.start();
    expect(retried.baseURL).toBe("http://127.0.0.1:49153");
    expect(runner.count((args) => args[0] === "network" && args[1] === "create")).toBe(2);

    await executor.close();
  });

  it("allows a fresh start after waitReady fails", async () => {
    const runner = new RecordingRunner();
    const executor = createExecutor(
      makeResolved(),
      makeManifest(),
      "{}",
      options(runner.run, { readiness: fastReadiness({ value: 0 }) }),
    );

    const first = await executor.start();
    await expect(
      first.waitReady(makeClient({ models: async () => [] })),
    ).rejects.toMatchObject({ code: "RUNTIME_BOOT_FAILED" });

    const second = await executor.start();
    expect(second.baseURL).toBe("http://127.0.0.1:49153");
    expect(runner.count((args) => args[0] === "network" && args[1] === "create")).toBe(2);

    await executor.close();
  });

  it("closes a container set that is still starting", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let imageStarted = false;
    const runner = new RecordingRunner(async (args) => {
      if (args[0] === "image" && args[1] === "inspect") {
        imageStarted = true;
        await gate;
      }
      return undefined;
    });
    const executor = createExecutor(makeResolved(), makeManifest(), "{}", options(runner.run));

    const startPromise = executor.start();
    expect(imageStarted).toBe(true);
    const closePromise = executor.close();
    release();

    const [started] = await Promise.all([startPromise, closePromise]);
    expect(started.baseURL).toBe("http://127.0.0.1:49153");
    expect(runner.count((args) => args[0] === "rm")).toBe(2);
    expect(runner.count((args) => args[0] === "network" && args[1] === "rm")).toBe(1);

    await executor.close();
  });

  it("returns a waitReady bound to /workspace", async () => {
    const runner = new RecordingRunner();
    const executor = createExecutor(makeResolved(), makeManifest(), "{}", options(runner.run));
    const started = await executor.start();
    const seen: string[] = [];
    const client = makeClient({
      agents: async (input) => {
        seen.push(input.location.directory);
        return [{ id: READY_AGENT }];
      },
    });

    await started.waitReady(client);
    expect(seen).toEqual(["/workspace"]);
    await executor.close();
  });

  it("rejects start after close", async () => {
    const runner = new RecordingRunner();
    const executor = createExecutor(makeResolved(), makeManifest(), "{}", options(runner.run));
    await executor.close();

    await expect(executor.start()).rejects.toBeInstanceOf(FoundryError);
  });

  it("propagates boot failures without leaking resources", async () => {
    const runner = new RecordingRunner((args) =>
      args[0] === "port" ? ok({ code: 1, stderr: "no port" }) : undefined,
    );
    const executor = createExecutor(makeResolved(), makeManifest(), "{}", options(runner.run));

    await expect(executor.start()).rejects.toMatchObject({ code: "RUNTIME_BOOT_FAILED" });
    expect(runner.count((args) => args[0] === "network" && args[1] === "rm")).toBe(1);
    await executor.close();
  });
});
