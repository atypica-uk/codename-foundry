import { readFileSync } from "node:fs";
import {
  GUARD_MARKER,
  GUARD_PLUGIN_ID,
  gitEnv,
  isShellDenied,
  isToolDenied,
  resolveShellWorkdir,
  resolveToolPath,
  scrubEnv,
  WORKSPACE_ROOT,
  GuardViolationError,
} from "./policy.js";

export { GUARD_MARKER, GUARD_PLUGIN_ID } from "./policy.js";

/** The registration handle returned by a plugin hook. */
export interface GuardHookRegistration {
  dispose: () => Promise<void> | void;
}

/** The tool event the guard inspects before execution. */
export interface GuardToolEvent {
  tool: string;
  input: unknown;
  codemode?: boolean;
  sessionID?: string;
  agent?: string;
}

/** The permission evaluation the guard maps to allow or deny. */
export interface GuardPermissionEvent {
  action: string;
  effect: "allow" | "deny" | "ask";
  resources: readonly string[];
  message?: string;
  sessionID?: string;
  agent?: string;
}

/** The shell creation event the guard rewrites. */
export interface GuardShellEvent {
  command: string;
  cwd: string;
  timeout?: number;
  shell?: string;
  env: Record<string, string | undefined>;
}

/** The subset of the real plugin context the guard needs. */
export interface GuardHookContext {
  location: { directory: string };
  tool: {
    hook: (
      name: "execute.before",
      callback: (event: GuardToolEvent) => void | Promise<void>,
    ) => Promise<GuardHookRegistration>;
  };
  permission: {
    hook: (
      name: "evaluate",
      callback: (event: GuardPermissionEvent) => void | Promise<void>,
    ) => Promise<GuardHookRegistration>;
  };
  shell: {
    hook: (
      name: "create.before",
      callback: (event: GuardShellEvent) => void | Promise<void>,
    ) => Promise<GuardHookRegistration>;
  };
}

/** The per-agent allowlist and denials mounted into the agent container. */
export interface GuardManifest {
  agents?: Record<string, { tools?: { allow?: string[]; deny?: string[] } }>;
}

/** Options for building a guard instance. */
export interface GuardOptions {
  workspaceRoot?: string;
  manifestPath?: string;
  manifest?: GuardManifest;
}

/** The default read-only manifest mount path inside the agent image. */
export const DEFAULT_MANIFEST_PATH = "/opt/foundry/manifest.json";

/** The cleanup function the plugin API accepts from `setup`. */
export type GuardCleanup = () => Promise<void> | void;

/** The plugin definition the OpenCode loader expects. */
export interface GuardPlugin {
  id: string;
  marker: string;
  setup: (context: GuardHookContext) => Promise<GuardCleanup>;
}

function requireRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new GuardViolationError(`${what} must be an object`);
  }
  return value as Record<string, unknown>;
}

/** Loads and validates the per-agent manifest mounted at `path`. */
export function loadGuardManifest(path: string): GuardManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new GuardViolationError(`guard manifest is not readable: ${path}`);
  }
  const record = requireRecord(parsed, "guard manifest");
  if (record.agents !== undefined) requireRecord(record.agents, "guard manifest agents");
  return record as GuardManifest;
}

function enforceAgentAllowlist(event: GuardToolEvent, manifest: GuardManifest): void {
  if (typeof event.agent !== "string" || event.agent === "") {
    throw new GuardViolationError("tool call is missing an agent id");
  }
  const agent = manifest.agents?.[event.agent];
  if (agent === undefined) {
    throw new GuardViolationError(`agent is not present in the guard manifest: ${event.agent}`);
  }
  const allow = agent.tools?.allow;
  if (!Array.isArray(allow) || !allow.includes(event.tool)) {
    throw new GuardViolationError(
      `tool is not allowed for agent "${event.agent}": ${event.tool}`,
    );
  }
}

function enforceTool(
  event: GuardToolEvent,
  sessionDir: string,
  workspaceRoot: string,
  manifest: GuardManifest,
): void {
  enforceAgentAllowlist(event, manifest);
  if (isToolDenied(event.tool)) throw new GuardViolationError(`tool is denied: ${event.tool}`);
  const input = requireRecord(event.input, "tool input");

  if (event.tool === "shell") {
    if (typeof input.command !== "string") {
      throw new GuardViolationError("shell command must be a string");
    }
    const workdir = resolveShellWorkdir(sessionDir, input.workdir, workspaceRoot);
    if (isShellDenied(input.command, 0, { cwd: workdir, sessionDir, workspaceRoot })) {
      throw new GuardViolationError(`shell command is denied: ${input.command}`);
    }
    event.input = {
      ...input,
      workdir,
    };
    return;
  }

  event.input = {
    ...input,
    path: resolveToolPath(sessionDir, input, workspaceRoot),
  };
}

function enforcePermission(event: GuardPermissionEvent): void {
  if (event.effect === "deny") return;
  if (isToolDenied(event.action)) {
    event.effect = "deny";
    event.message = `permission action is denied: ${event.action}`;
    return;
  }
  if (event.effect === "ask") {
    event.effect = "deny";
    event.message = `permission requires approval and is denied in isolated mode: ${event.action}`;
  }
}

function enforceShell(event: GuardShellEvent, sessionDir: string, workspaceRoot: string): void {
  if (typeof event.command !== "string") {
    throw new GuardViolationError("shell command must be a string");
  }
  const cwd = resolveShellWorkdir(sessionDir, event.cwd, workspaceRoot);
  if (isShellDenied(event.command, 0, { cwd, sessionDir, workspaceRoot })) {
    throw new GuardViolationError(`shell command is denied: ${event.command}`);
  }
  event.cwd = cwd;
  event.env = { ...scrubEnv(event.env ?? {}), ...gitEnv() };
}

/** Builds a guard plugin instance, optionally rooted at a test workspace. */
export function createGuard(options: GuardOptions = {}): GuardPlugin {
  const workspaceRoot =
    options.workspaceRoot ?? process.env.FOUNDRY_WORKSPACE_ROOT ?? WORKSPACE_ROOT;

  return {
    id: GUARD_PLUGIN_ID,
    marker: GUARD_MARKER,
    async setup(context) {
      const sessionDir = context.location.directory;
      const manifest =
        options.manifest ??
        loadGuardManifest(
          options.manifestPath ?? process.env.FOUNDRY_MANIFEST ?? DEFAULT_MANIFEST_PATH,
        );
      const registrations = await Promise.all([
        context.tool.hook("execute.before", async (event) =>
          enforceTool(event, sessionDir, workspaceRoot, manifest),
        ),
        context.permission.hook("evaluate", async (event) => enforcePermission(event)),
        context.shell.hook("create.before", async (event) =>
          enforceShell(event, sessionDir, workspaceRoot),
        ),
      ]);

      return async () => {
        for (const registration of registrations.reverse()) {
          await registration.dispose();
        }
      };
    },
  };
}

const guard = createGuard();

export default guard;
