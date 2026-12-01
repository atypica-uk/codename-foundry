import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FoundryError, isFoundryError } from "../errors";
import type { ResolvedIsolatedConfig } from "./config";
import type {
  Executor,
  ReadinessClient,
  ReadinessList,
  ReadinessPlugin,
} from "./executor";
import type { AgentManifest } from "./manifest";

/** The label carrying the per-instance identifier. */
export const FOUNDRY_INSTANCE_LABEL = "foundry.instance";

/** The label carrying the owning host process identifier. */
export const FOUNDRY_OWNER_LABEL = "foundry.owner";

/** The workspace mount and readiness directory inside the agent container. */
export const CONTAINER_WORKSPACE = "/workspace";

/** The agent server port inside the container. */
export const CONTAINER_PORT = 4096;

/** The default readiness poll interval. */
export const READINESS_INTERVAL_MS = 100;

/** The default readiness deadline. */
export const READINESS_TIMEOUT_MS = 10_000;

/** The default deadline for one container CLI invocation. */
export const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;

const CONTAINER_UID_FALLBACK = 1000;
const CONTAINER_GID_FALLBACK = 1000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/** Options for one injected container CLI invocation. */
export interface ContainerRunOptions {
  env?: Record<string, string>;
}

/** The captured result of one container CLI invocation. */
export interface ContainerRunResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** The injected seam over the container CLI; failures are returned, not thrown. */
export type ContainerRunner = (
  args: readonly string[],
  options?: ContainerRunOptions,
) => Promise<ContainerRunResult>;

/** A live container set and its loopback server. */
export interface IsolatedContainer {
  baseURL: string;
  headers: Record<string, string>;
  waitReady(client: ReadinessClient): Promise<void>;
  close(): Promise<void>;
}

/** Timing seams for readiness polling. */
export interface ReadinessOptions {
  intervalMs?: number;
  timeoutMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

/** A signal source seam so tests can drive teardown without real signals. */
export interface SignalSource {
  on(signal: NodeJS.Signals, listener: () => void | Promise<void>): () => void;
}

/** Construction seams for a container set. */
export interface ContainerSetOptions {
  runner?: ContainerRunner;
  ownerPID?: number;
  uid?: number;
  gid?: number;
  signals?: SignalSource;
  readiness?: ReadinessOptions;
  commandTimeoutMs?: number;
}

const SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM"];

function bootFailed(message: string, cause?: unknown): FoundryError {
  return new FoundryError({
    code: "RUNTIME_BOOT_FAILED",
    message,
    ...(cause === undefined ? {} : { cause }),
  });
}

function normalizeBoot(error: unknown): FoundryError {
  if (isFoundryError(error)) return error;
  return bootFailed(error instanceof Error ? error.message : String(error), error);
}

function detail(result: ContainerRunResult): string {
  const text = result.stderr.trim() || result.stdout.trim();
  return text === "" ? `exit code ${result.code}` : text;
}

async function mustRun(
  runner: ContainerRunner,
  args: readonly string[],
  action: string,
): Promise<string> {
  let result: ContainerRunResult;
  try {
    result = await runner(args);
  } catch (error) {
    throw bootFailed(
      `Failed to ${action}: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
  if (result.code !== 0) throw bootFailed(`Failed to ${action}: ${detail(result)}`);
  return result.stdout;
}

async function bestEffort(runner: ContainerRunner, args: readonly string[]): Promise<void> {
  try {
    await runner(args);
  } catch {
    return;
  }
}

/**
 * Creates the default container runner for a container CLI executable.
 *
 * Non-zero exits are returned as results; only process-level failures reject.
 */
export function createContainerRunner(
  command: string,
  timeoutMs: number = DEFAULT_COMMAND_TIMEOUT_MS,
): ContainerRunner {
  return (args, options = {}) =>
    new Promise<ContainerRunResult>((resolve, reject) => {
      execFile(
        command,
        [...args],
        {
          encoding: "utf8",
          maxBuffer: MAX_OUTPUT_BYTES,
          killSignal: "SIGKILL",
          ...(timeoutMs > 0 ? { timeout: timeoutMs } : {}),
          ...(options.env === undefined ? {} : { env: options.env }),
        },
        (error, stdout, stderr) => {
          if (error === null) {
            resolve({ stdout, stderr, code: 0 });
            return;
          }
          if (error.killed) {
            reject(new Error(`command timed out after ${timeoutMs}ms`));
            return;
          }
          const code = (error as NodeJS.ErrnoException).code;
          if (typeof code === "number") {
            resolve({ stdout, stderr, code });
            return;
          }
          reject(error);
        },
      );
    });
}

/**
 * Bounds every runner invocation with a deadline.
 *
 * A timeout rejects the call so `mustRun` can map it to `RUNTIME_BOOT_FAILED`
 * and startup/teardown can proceed instead of waiting forever.
 */
export function withCommandTimeout(
  runner: ContainerRunner,
  timeoutMs: number,
): ContainerRunner {
  if (timeoutMs <= 0) return runner;
  return (args, options) =>
    new Promise<ContainerRunResult>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`command timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      let pending: Promise<ContainerRunResult>;
      try {
        pending = runner(args, options);
      } catch (error) {
        settled = true;
        clearTimeout(timer);
        reject(error);
        return;
      }
      pending.then(
        (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(result);
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(error);
        },
      );
    });
}

function processSignalSource(): SignalSource {
  return {
    on(signal, listener) {
      let fired = false;
      const handler = () => {
        if (fired) return;
        fired = true;
        void Promise.resolve()
          .then(listener)
          .catch(() => undefined)
          .finally(() => {
            process.removeListener(signal, handler);
            try {
              process.kill(process.pid, signal);
            } catch {
              return;
            }
          });
      };
      process.on(signal, handler);
      return () => {
        process.removeListener(signal, handler);
      };
    },
  };
}

function installSignals(
  listener: () => void | Promise<void>,
  source: SignalSource,
): () => void {
  const removers = SIGNALS.map((signal) => source.on(signal, listener));
  return () => {
    for (const remove of removers) remove();
  };
}

function instanceID(networkName: string): string {
  const prefix = "foundry-";
  return networkName.startsWith(prefix) ? networkName.slice(prefix.length) : networkName;
}

function networkCreateArgs(resolved: ResolvedIsolatedConfig, ownerPID: number): string[] {
  const instance = instanceID(resolved.networkName);
  return [
    "network",
    "create",
    "--driver",
    "bridge",
    "--internal",
    "--label",
    `${FOUNDRY_INSTANCE_LABEL}=${instance}`,
    "--label",
    `${FOUNDRY_OWNER_LABEL}=${ownerPID}`,
    resolved.networkName,
  ];
}

function proxyRunArgs(
  resolved: ResolvedIsolatedConfig,
  ownerPID: number,
  envFile: string,
): string[] {
  const instance = instanceID(resolved.networkName);
  return [
    "run",
    "-d",
    "--name",
    resolved.proxyName,
    "--label",
    `${FOUNDRY_INSTANCE_LABEL}=${instance}`,
    "--label",
    `${FOUNDRY_OWNER_LABEL}=${ownerPID}`,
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
  ];
}

function proxyInspectArgs(resolved: ResolvedIsolatedConfig): string[] {
  return [
    "inspect",
    "--format",
    `{{(index .NetworkSettings.Networks "${resolved.networkName}").IPAddress}}`,
    resolved.proxyName,
  ];
}

function agentRunArgs(
  resolved: ResolvedIsolatedConfig,
  ownerPID: number,
  uid: number,
  gid: number,
  proxyIP: string,
  files: { config: string; curated: string; password: string },
): string[] {
  const instance = instanceID(resolved.networkName);
  return [
    "run",
    "-d",
    "--name",
    resolved.containerName,
    "--label",
    `${FOUNDRY_INSTANCE_LABEL}=${instance}`,
    "--label",
    `${FOUNDRY_OWNER_LABEL}=${ownerPID}`,
    "--network",
    resolved.networkName,
    "--add-host",
    `proxy:${proxyIP}`,
    "--dns",
    "0.0.0.0",
    "-p",
    `127.0.0.1::${CONTAINER_PORT}`,
    "--user",
    `${uid}:${gid}`,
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
    `type=bind,source=${resolved.workspace},destination=${CONTAINER_WORKSPACE}`,
    "--mount",
    `type=bind,source=${files.config},destination=/opt/foundry/config/opencode.json,readonly`,
    "--mount",
    `type=bind,source=${files.curated},destination=/opt/foundry/config/curated,readonly`,
    "--mount",
    `type=bind,source=${files.password},destination=/opt/foundry/secrets/server-password,readonly`,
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
  ];
}

async function ensureImage(runner: ContainerRunner, image: string): Promise<void> {
  let result: ContainerRunResult;
  try {
    result = await runner(["image", "inspect", image]);
  } catch (error) {
    throw bootFailed(
      `Failed to inspect the container image: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
  if (result.code !== 0) {
    throw bootFailed(
      `Container image "${image}" is not available locally; run "mise run isolated-image" to build it`,
    );
  }
}

function parseProxyIP(stdout: string): string {
  const value = (stdout.split(/\r?\n/)[0] ?? "").trim();
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!match) throw bootFailed(`Proxy container has no usable internal IP: ${value}`);
  for (const octet of match.slice(1)) {
    const number = Number(octet);
    if (number < 0 || number > 255) {
      throw bootFailed(`Proxy container has no usable internal IP: ${value}`);
    }
  }
  return value;
}

function parseHostPort(stdout: string): number {
  const value = (stdout.split(/\r?\n/)[0] ?? "").trim();
  const match = /^(127\.0\.0\.1):(\d+)$/.exec(value);
  if (!match) throw bootFailed(`Agent port is not published on loopback: ${value}`);
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw bootFailed(`Agent port is invalid: ${value}`);
  }
  return port;
}

function proxyEnvironment(resolved: ResolvedIsolatedConfig): string {
  const routes = Object.fromEntries(Object.entries(resolved.routes));
  const credentials = Object.fromEntries(Object.entries(resolved.credentials));
  return [
    "FOUNDRY_ROLE=proxy",
    `FOUNDRY_PROXY_TOKEN=${resolved.proxyToken}`,
    `FOUNDRY_ROUTES=${JSON.stringify(routes)}`,
    `FOUNDRY_CREDENTIALS=${JSON.stringify(credentials)}`,
  ]
    .map((line) => `${line}\n`)
    .join("");
}

function hostIdentity(): { uid: number; gid: number } {
  return {
    uid: typeof process.getuid === "function" ? process.getuid() : CONTAINER_UID_FALLBACK,
    gid: typeof process.getgid === "function" ? process.getgid() : CONTAINER_GID_FALLBACK,
  };
}

function unwrapList<T>(value: ReadinessList<T>): readonly T[] {
  if ("data" in value) return value.data;
  return value;
}

function guardIsActive(plugins: readonly ReadinessPlugin[]): boolean {
  return plugins.some(
    (plugin) =>
      typeof plugin.id === "string" &&
      /guard/i.test(plugin.id) &&
      plugin.state.status === "active",
  );
}

function unwrapError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readinessFailure(
  client: ReadinessClient,
  manifest: AgentManifest,
): Promise<string | undefined> {
  return Promise.all([
    client.agent.list({ location: { directory: CONTAINER_WORKSPACE } }),
    client.plugin.list({ location: { directory: CONTAINER_WORKSPACE } }),
    client.model.list({ location: { directory: CONTAINER_WORKSPACE } }),
  ]).then(
    ([agents, plugins, models]) => {
      try {
        const missing: string[] = [];
        const agentIDs = new Set(unwrapList(agents).map((agent) => agent.id));
        for (const id of Object.keys(manifest.agents)) {
          if (!agentIDs.has(id)) missing.push(`agent ${id}`);
        }
        const pluginList = unwrapList(plugins);
        for (const plugin of pluginList) {
          if (!plugin.state || typeof plugin.state.status !== "string") {
            throw new TypeError("plugin entry is missing state");
          }
        }
        if (!guardIsActive(pluginList)) missing.push("guard plugin is not active");
        const listed = new Set(
          unwrapList(models).map((model) => `${model.providerID}/${model.modelID}`),
        );
        for (const [providerID, modelIDs] of Object.entries(manifest.models)) {
          for (const modelID of modelIDs) {
            const key = `${providerID}/${modelID}`;
            if (!listed.has(key)) missing.push(`model ${key}`);
          }
        }
        return missing.length === 0 ? undefined : missing.join(", ");
      } catch (error) {
        return `readiness request failed: ${unwrapError(error)}`;
      }
    },
    (error: unknown) => `readiness request failed: ${unwrapError(error)}`,
  );
}

const defaultSleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const READINESS_TIMEOUT_MESSAGE = "readiness request timed out";

function probeWithDeadline(
  client: ReadinessClient,
  manifest: AgentManifest,
  deadline: number,
  now: () => number,
): Promise<string | undefined> {
  const remaining = deadline - now();
  if (remaining <= 0) return Promise.resolve(READINESS_TIMEOUT_MESSAGE);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(READINESS_TIMEOUT_MESSAGE), remaining);
  });
  return Promise.race([readinessFailure(client, manifest), timedOut]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * Polls the authenticated server until the guard, agents and models are ready.
 *
 * Every configured agent must appear, the guard plugin must be active and every
 * configured model must be listed. The default deadline is 10 s; failure throws
 * `RUNTIME_BOOT_FAILED`.
 */
export async function waitForReadiness(
  client: ReadinessClient,
  manifest: AgentManifest,
  options: ReadinessOptions = {},
): Promise<void> {
  const intervalMs = options.intervalMs ?? READINESS_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? READINESS_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const deadline = now() + timeoutMs;
  let lastFailure: string | undefined;
  let timedOut = false;

  for (;;) {
    const failure = (await probeWithDeadline(client, manifest, deadline, now)) ?? "";
    if (failure === "") return;
    if (failure === READINESS_TIMEOUT_MESSAGE) timedOut = true;
    else lastFailure = failure;
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await sleep(Math.min(intervalMs, remaining));
  }

  const detail =
    lastFailure ?? (timedOut ? READINESS_TIMEOUT_MESSAGE : "readiness probe has not run");
  const suffix = timedOut && lastFailure ? `; ${READINESS_TIMEOUT_MESSAGE}` : "";
  throw bootFailed(`Isolated agent did not become ready: ${detail}${suffix}`);
}

/**
 * Starts the internal network, proxy, agent container and loopback port.
 *
 * The proxy is inspected for its internal IP before the agent starts. Any
 * failure tears the whole set down and throws `RUNTIME_BOOT_FAILED`.
 */
export async function startContainerSet(
  resolved: ResolvedIsolatedConfig,
  manifest: AgentManifest,
  configContent: string,
  options: ContainerSetOptions = {},
): Promise<IsolatedContainer> {
  const commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const runner = withCommandTimeout(
    options.runner ?? createContainerRunner(resolved.command, commandTimeoutMs),
    commandTimeoutMs,
  );
  const ownerPID = options.ownerPID ?? process.pid;
  const identity = hostIdentity();
  const uid = options.uid ?? identity.uid;
  const gid = options.gid ?? identity.gid;
  const signals = options.signals ?? processSignalSource();

  let tempDir: string;
  try {
    tempDir = mkdtempSync(path.join(tmpdir(), "foundry-"));
  } catch (error) {
    throw bootFailed(
      `Failed to create the runtime directory: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
  const configFile = path.join(tempDir, "opencode.json");
  const curatedDir = path.join(tempDir, "curated");
  const passwordFile = path.join(tempDir, "server-password");
  const envFile = path.join(tempDir, "proxy.env");

  let closed: Promise<void> | undefined;
  let removeSignals: (() => void) | undefined;
  let startupComplete = false;
  let markStartupComplete: () => void = () => undefined;
  const startupDone = new Promise<void>((resolve) => {
    markStartupComplete = resolve;
  });

  const finishStartup = (): void => {
    if (startupComplete) return;
    startupComplete = true;
    markStartupComplete();
  };

  const close = (): Promise<void> => {
    if (closed !== undefined) return closed;
    removeSignals?.();
    removeSignals = undefined;
    closed = (async () => {
      await bestEffort(runner, ["rm", "-f", resolved.containerName]);
      await bestEffort(runner, ["rm", "-f", resolved.proxyName]);
      await bestEffort(runner, ["network", "rm", resolved.networkName]);
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        return;
      }
    })();
    return closed;
  };

  removeSignals = installSignals(
    () => (startupComplete ? close() : startupDone.then(() => close())),
    signals,
  );

  try {
    writeFileSync(configFile, configContent, { mode: 0o600 });
    mkdirSync(curatedDir, { mode: 0o700 });
    writeFileSync(passwordFile, resolved.serverPassword, { mode: 0o600 });
    writeFileSync(envFile, proxyEnvironment(resolved), { mode: 0o600 });

    await ensureImage(runner, resolved.image);
    await mustRun(runner, networkCreateArgs(resolved, ownerPID), "create the internal network");
    await mustRun(runner, proxyRunArgs(resolved, ownerPID, envFile), "start the proxy container");
    await mustRun(
      runner,
      ["network", "connect", "bridge", resolved.proxyName],
      "attach the proxy to the default bridge",
    );
    const proxyIP = parseProxyIP(
      await mustRun(runner, proxyInspectArgs(resolved), "inspect the proxy container"),
    );
    await mustRun(
      runner,
      agentRunArgs(resolved, ownerPID, uid, gid, proxyIP, {
        config: configFile,
        curated: curatedDir,
        password: passwordFile,
      }),
      "start the agent container",
    );
    const port = parseHostPort(
      await mustRun(
        runner,
        ["port", resolved.containerName, String(CONTAINER_PORT)],
        "discover the agent port",
      ),
    );

    finishStartup();

    const waitReady = async (client: ReadinessClient): Promise<void> => {
      try {
        await waitForReadiness(client, manifest, options.readiness);
      } catch (error) {
        await close();
        throw error;
      }
    };

    return {
      baseURL: `http://127.0.0.1:${port}`,
      headers: {
        Authorization: `Basic ${Buffer.from(`opencode:${resolved.serverPassword}`).toString("base64")}`,
      },
      waitReady,
      close,
    };
  } catch (error) {
    finishStartup();
    await close();
    throw normalizeBoot(error);
  }
}

/**
 * Creates the runtime executor over one lazily started container set.
 *
 * Concurrent starts share one start promise; close is idempotent and a closed
 * executor refuses to start again.
 */
export function createExecutor(
  resolved: ResolvedIsolatedConfig,
  manifest: AgentManifest,
  configContent: string,
  options: ContainerSetOptions = {},
): Executor {
  let starting: Promise<IsolatedContainer> | undefined;
  let container: IsolatedContainer | undefined;
  let closing: Promise<void> | undefined;

  const ensureStarted = (): Promise<IsolatedContainer> => {
    if (starting === undefined) {
      starting = startContainerSet(resolved, manifest, configContent, options).then(
        (value) => {
          container = value;
          return value;
        },
        (error: unknown) => {
          starting = undefined;
          throw error;
        },
      );
    }
    return starting;
  };

  return {
    async start() {
      if (closing !== undefined) {
        throw bootFailed("Isolated executor is closed");
      }
      const current = await ensureStarted();
      return {
        baseURL: current.baseURL,
        headers: current.headers,
        waitReady: async (client) => {
          try {
            await current.waitReady(client);
          } catch (error) {
            if (container === current) {
              container = undefined;
              starting = undefined;
            }
            throw error;
          }
        },
      };
    },
    close() {
      if (closing === undefined) {
        closing = (async () => {
          if (container !== undefined) {
            await container.close();
            return;
          }
          if (starting !== undefined) {
            try {
              const pending = await starting;
              await pending.close();
            } catch {
              return;
            }
          }
        })();
      }
      return closing;
    },
  };
}
