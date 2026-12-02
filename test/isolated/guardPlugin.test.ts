import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createGuard,
  GUARD_MARKER,
  GUARD_PLUGIN_ID,
  type GuardHookContext,
} from "../../isolated/src/guard";
import { GuardViolationError } from "../../isolated/src/guard/policy";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

const MANIFEST = {
  agents: {
    worker: {
      tools: { allow: ["read", "write", "edit", "glob", "grep", "shell"] },
    },
    readonly: { tools: { allow: ["read"] } },
    engineer: {
      tools: { allow: ["read", "write", "edit", "glob", "grep", "shell"] },
    },
  },
};

type Hook = (event: Record<string, unknown>) => void | Promise<void>;

interface HookStore {
  tool?: Hook;
  permission?: Hook;
  shell?: Hook;
}

function makeContext(directory: string, store: HookStore): GuardHookContext {
  const register = (slot: keyof HookStore) => async (name: string, callback: Hook) => {
    expect(name).toBe(
      slot === "tool" ? "execute.before" : slot === "permission" ? "evaluate" : "create.before",
    );
    store[slot] = callback;
    return { dispose: async () => {} };
  };
  return {
    location: { directory },
    tool: { hook: register("tool") },
    permission: { hook: register("permission") },
    shell: { hook: register("shell") },
  } as unknown as GuardHookContext;
}

let root: string;
let session: string;
let outside: string;
let store: HookStore;
let guard: ReturnType<typeof createGuard>;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "foundry-guard-plugin-")));
  session = join(root, "session");
  outside = join(root, "outside");
  mkdirSync(session);
  mkdirSync(outside);
  store = {};
  guard = createGuard({ workspaceRoot: root, manifest: MANIFEST });
});

describe("guard plugin", () => {
  it("exposes the readiness id and a marker", () => {
    expect(guard.id).toBe(GUARD_PLUGIN_ID);
    expect(guard.id).toBe("foundry.guard");
    expect(guard.marker).toBe(GUARD_MARKER);
  });

  it("registers all three hooks through the plugin API and disposes them", async () => {
    const context = makeContext(session, store);
    const cleanup = await guard.setup(context);

    expect(typeof store.tool).toBe("function");
    expect(typeof store.permission).toBe("function");
    expect(typeof store.shell).toBe("function");
    expect(typeof cleanup).toBe("function");
    await cleanup?.();
  });

  it("denies unknown, network and mutating tools in execute.before", async () => {
    await guard.setup(makeContext(session, store));

    for (const tool of ["webfetch", "browser", "mcp__github__search", "unknown", "patch", "cd"]) {
      await expect(
        store.tool!({ tool, input: {}, agent: "worker" }),
      ).rejects.toThrow(GuardViolationError);
    }
  });

  it("enforces per-agent allowlists and defaults unknown agents to deny", async () => {
    await guard.setup(makeContext(session, store));

    await expect(
      store.tool!({ tool: "write", input: { path: "x.txt" }, agent: "readonly" }),
    ).rejects.toThrow(GuardViolationError);
    await expect(
      store.tool!({ tool: "edit", input: { path: "x.txt" }, agent: "readonly" }),
    ).rejects.toThrow(GuardViolationError);
    await expect(
      store.tool!({ tool: "shell", input: { command: "echo hi" }, agent: "readonly" }),
    ).rejects.toThrow(GuardViolationError);
    await expect(
      store.tool!({ tool: "read", input: { path: "x.txt" } }),
    ).rejects.toThrow(GuardViolationError);
    await expect(
      store.tool!({ tool: "read", input: { path: "x.txt" }, agent: "absent" }),
    ).rejects.toThrow(GuardViolationError);

    const readEvent = { tool: "read", input: { path: "x.txt" }, agent: "readonly" };
    await store.tool!(readEvent);
    expect(readEvent.input).toEqual({ path: join(session, "x.txt") });

    const engineerEvent = { tool: "write", input: { path: "x.txt" }, agent: "engineer" };
    await store.tool!(engineerEvent);
    expect(engineerEvent.input).toEqual({ path: join(session, "x.txt") });
  });

  it("rewrites permitted file paths to their confined real path", async () => {
    await guard.setup(makeContext(session, store));
    const event = { tool: "read", input: { path: "inside.txt", offset: 1 }, agent: "worker" };

    await store.tool!(event);

    expect(event.input).toEqual({ path: join(session, "inside.txt"), offset: 1 });
  });

  it("rejects file escapes, missing paths and symlinks", async () => {
    await guard.setup(makeContext(session, store));
    symlinkSync(outside, join(session, "escape"));

    await expect(store.tool!({ tool: "write", input: { path: "../outside" }, agent: "worker" })).rejects.toThrow(
      GuardViolationError,
    );
    await expect(store.tool!({ tool: "glob", input: {}, agent: "worker" })).rejects.toThrow(GuardViolationError);
    await expect(store.tool!({ tool: "grep", input: { pattern: "x" }, agent: "worker" })).rejects.toThrow(
      GuardViolationError,
    );
    await expect(store.tool!({ tool: "edit", input: { path: "escape/secret.txt" }, agent: "worker" })).rejects.toThrow(
      GuardViolationError,
    );
  });

  it("enforces shell commands and workdirs in execute.before", async () => {
    await guard.setup(makeContext(session, store));

    await expect(
      store.tool!({ tool: "shell", input: { command: "curl https://example.com" }, agent: "worker" }),
    ).rejects.toThrow(GuardViolationError);
    await expect(
      store.tool!({ tool: "shell", input: { command: "git status", workdir: "/etc" }, agent: "worker" }),
    ).rejects.toThrow(GuardViolationError);

    const event = { tool: "shell", input: { command: "git status" }, agent: "worker" };
    await store.tool!(event);
    expect(event.input).toEqual({ command: "git status", workdir: session });
  });

  it("maps ask to allow or deny and never leaves ask", async () => {
    await guard.setup(makeContext(session, store));

    const denied = { action: "webfetch", effect: "ask", resources: [] };
    await store.permission!(denied);
    expect(denied.effect).toBe("deny");
    expect(denied).toHaveProperty("message");

    const allowed = { action: "read", effect: "ask", resources: [] };
    await store.permission!(allowed);
    expect(allowed.effect).toBe("deny");

    const alreadyDenied = { action: "read", effect: "deny", resources: [] };
    await store.permission!(alreadyDenied);
    expect(alreadyDenied.effect).toBe("deny");

    for (const action of ["read", "write", "edit", "glob", "grep", "shell", "browser", "unknown"]) {
      const event = { action, effect: "ask", resources: [] };
      await store.permission!(event);
      expect(event.effect, action).not.toBe("ask");
      expect(["allow", "deny"]).toContain(event.effect);
    }
  });

  it("enforces shell creation workdir, command and environment", async () => {
    await guard.setup(makeContext(session, store));

    await expect(
      store.shell!({ command: "curl https://example.com", cwd: session, env: {} }),
    ).rejects.toThrow(GuardViolationError);
    await expect(
      store.shell!({ command: "git status", cwd: "/etc", env: {} }),
    ).rejects.toThrow(GuardViolationError);

    const event: Record<string, unknown> = {
      command: "git status",
      cwd: join(session, "sub"),
      env: {
        PATH: "/usr/bin",
        GIT_DIR: "/workspace/session/.git",
        SSH_AUTH_SOCK: "/tmp/agent.sock",
        HTTPS_PROXY: "http://proxy",
        OPENAI_API_KEY: "sk",
      },
    };
    await store.shell!(event);

    expect(event.cwd).toBe(join(session, "sub"));
    const env = event.env as Record<string, string>;
    expect(env.PATH).toBe("/usr/bin");
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.SSH_AUTH_SOCK).toBeUndefined();
    expect(env.HTTPS_PROXY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
    expect(env.GIT_CONFIG_SYSTEM).toBe("/dev/null");
    expect(env.GIT_CONFIG_KEY_1).toBe("core.hooksPath");
    expect(env.GIT_CONFIG_VALUE_1).toBe("/dev/null");
    expect(env.GIT_CONFIG_KEY_2).toBe("core.fsmonitor");
    expect(env.GIT_CONFIG_VALUE_2).toBe("false");
    expect(env.GIT_CONFIG_KEY_3).toBe("credential.helper");
    expect(env.GIT_CONFIG_VALUE_3).toBe("");
    expect(Object.keys(env).some((key) => key.includes("include"))).toBe(false);
  });
});

describe("built plugin package", () => {
  let built: string;
  let previousManifest: string | undefined;

  beforeAll(() => {
    built = mkdtempSync(join(tmpdir(), "foundry-guard-build-"));
    execFileSync(
      process.execPath,
      [
        join(repoRoot, "node_modules/typescript/bin/tsc"),
        "-p",
        join(repoRoot, "isolated/tsconfig.json"),
        "--outDir",
        built,
      ],
      { cwd: repoRoot, stdio: "pipe" },
    );
    mkdirSync(join(built, "plugins/guard"), { recursive: true });
    copyFileSync(
      join(repoRoot, "isolated/src/guard/package.json"),
      join(built, "guard/package.json"),
    );
    copyFileSync(
      join(repoRoot, "isolated/src/plugins/guard/package.json"),
      join(built, "plugins/guard/package.json"),
    );
    copyFileSync(
      join(repoRoot, "isolated/src/plugins/guard/index.js"),
      join(built, "plugins/guard/index.js"),
    );
    const manifestPath = join(built, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify(MANIFEST));
    previousManifest = process.env.FOUNDRY_MANIFEST;
    process.env.FOUNDRY_MANIFEST = manifestPath;
  });

  afterAll(() => {
    if (previousManifest === undefined) delete process.env.FOUNDRY_MANIFEST;
    else process.env.FOUNDRY_MANIFEST = previousManifest;
    rmSync(built, { recursive: true, force: true });
  });

  it("loads its package entry and installs the same guard", async () => {
    const entry = (await import(pathToFileURL(join(built, "plugins/guard/index.js")).href)) as {
      default: { id: string; marker: string; setup: (context: GuardHookContext) => Promise<unknown> };
    };
    const plugin = entry.default;

    expect(plugin.id).toBe(GUARD_PLUGIN_ID);
    expect(plugin.marker).toBe(GUARD_MARKER);
    expect(typeof plugin.setup).toBe("function");

    const builtStore: HookStore = {};
    const builtRoot = realpathSync(mkdtempSync(join(tmpdir(), "foundry-guard-built-")));
    const builtSession = join(builtRoot, "session");
    mkdirSync(builtSession);
    writeFileSync(join(builtSession, "file.txt"), "x");
    try {
      const context = makeContext(builtSession, builtStore);
      await plugin.setup(context);
      expect(typeof builtStore.tool).toBe("function");
      expect(typeof builtStore.permission).toBe("function");
      expect(typeof builtStore.shell).toBe("function");
    } finally {
      rmSync(builtRoot, { recursive: true, force: true });
    }
  });
});
