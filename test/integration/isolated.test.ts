import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { resolveIsolatedConfig } from "../../src/runtime/isolated/config";
import { GUARD_PLUGIN_ID, generateOpenCodeConfig } from "../../src/runtime/isolated/configFile";
import { startContainerSet, type IsolatedContainer } from "../../src/runtime/isolated/container";
import { createUnixFetch } from "../../src/runtime/isolated/fetch";
import { buildManifest } from "../../src/runtime/isolated/manifest";
import { createClient } from "../../src/runtime/runtime";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const isolatedRoot = join(repoRoot, "isolated");
const stubScript = join(repoRoot, "test/integration/isolated-stub-provider.mjs");
const image = "foundry/isolated:dev";
const providerKey = "integration-provider-key";
const providerName = "openai";
const primaryModel = { providerID: providerName, modelID: "gpt-4o-mini" };
const secondaryModel = { providerID: providerName, modelID: "gpt-4o" };
const agentsMarker = "FOUNDRY_HOSTILE_AGENTS_MARKER_9f3a";
const claudeMarker = "FOUNDRY_HOSTILE_CLAUDE_MARKER_9f3a";
const pluginMarker = ".hostile-plugin-ran";

interface ContainerInspect {
  Config: {
    Env?: string[];
    Cmd?: string[] | null;
    Entrypoint?: string[] | null;
  };
  HostConfig: { NetworkMode: string };
  Path: string;
  Args: string[] | null;
}

interface InstructionTables {
  instruction_entry: Array<Record<string, unknown>>;
  instruction_blob: Array<Record<string, unknown>>;
  instruction_state: Array<Record<string, unknown>>;
}

interface GuardProbe {
  allowed: { read: string; write: string };
  denied: Record<string, string>;
  gitEnv: Record<string, string>;
}

function docker(args: string[], timeout = 60_000): string {
  return execFileSync("docker", args, {
    encoding: "utf8",
    timeout,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function bestEffortDocker(args: string[]): void {
  try {
    docker(args, 30_000);
  } catch {
    return;
  }
}

function dockerAvailable(): boolean {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

function imageAvailable(tag: string): boolean {
  try {
    execFileSync("docker", ["image", "inspect", tag], { stdio: "ignore", timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

function ensureImage(): void {
  if (imageAvailable(image)) return;
  execFileSync(
    "docker",
    ["build", "-f", join(isolatedRoot, "Dockerfile"), isolatedRoot, "-t", image],
    { stdio: "inherit", timeout: 600_000 },
  );
}

function inspectContainer(name: string): ContainerInspect {
  const parsed = JSON.parse(docker(["inspect", name])) as ContainerInspect[];
  const info = parsed[0];
  if (info === undefined) throw new Error(`container not found: ${name}`);
  return info;
}

function runNodeInContainer(name: string, script: string): string {
  return docker(["exec", name, "node", "--input-type=module", "-e", script]);
}

function parseLastLine<T>(output: string): T {
  const lines = output
    .trim()
    .split("\n")
    .filter((line) => line.trim() !== "");
  const last = lines[lines.length - 1];
  if (last === undefined) throw new Error("command produced no JSON output");
  return JSON.parse(last) as T;
}

async function pollUntil<T>(
  label: string,
  timeoutMs: number,
  intervalMs: number,
  probe: () => T | undefined,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = probe();
      if (value !== undefined) return value;
    } catch {
      if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    }
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

function labelled(kind: "ps" | "network ls", instance: string): string[] {
  const args =
    kind === "ps"
      ? ["ps", "-a", "--filter", `label=foundry.instance=${instance}`, "--format", "{{.Names}}"]
      : ["network", "ls", "--filter", `label=foundry.instance=${instance}`, "--format", "{{.Name}}"];
  return docker(args)
    .trim()
    .split("\n")
    .filter((line) => line.trim() !== "");
}

function instructionTables(container: string): InstructionTables {
  const script = [
    'import { DatabaseSync } from "node:sqlite";',
    'const db = new DatabaseSync("/tmp/opencode/state.db");',
    "const tables = {};",
    'for (const name of ["instruction_entry", "instruction_blob", "instruction_state"]) {',
    '  tables[name] = db.prepare("SELECT * FROM " + name).all();',
    "}",
    "db.close();",
    "console.log(JSON.stringify(tables));",
  ].join("\n");
  return parseLastLine<InstructionTables>(runNodeInContainer(container, script));
}

function startStub(input: {
  name: string;
  network: string;
  instance: string;
  image: string;
  script: string;
}): void {
  docker([
    "run",
    "-d",
    "--name",
    input.name,
    "--label",
    `foundry.instance=${input.instance}`,
    "--network",
    input.network,
    "--entrypoint",
    "node",
    "--mount",
    `type=bind,source=${input.script},destination=/stub/provider.mjs,readonly`,
    input.image,
    "/stub/provider.mjs",
  ]);
}

async function waitForStub(name: string): Promise<void> {
  await pollUntil("stub provider health", 30_000, 250, () => {
    const script = [
      'const response = await fetch("http://127.0.0.1:8080/__health");',
      "process.exit(response.ok ? 0 : 1);",
    ].join("\n");
    docker(["exec", name, "node", "--input-type=module", "-e", script]);
    return true;
  });
}

function guardProbe(container: string): GuardProbe {
  const script = [
    'import plugin from "/opt/foundry/plugins/guard/index.js";',
    "const hooks = {};",
    "const context = {",
    '  location: { directory: "/workspace" },',
    '  tool: { hook: async (_name, callback) => { hooks.tool = callback; return { dispose() {} }; } },',
    '  permission: { hook: async (_name, callback) => { hooks.permission = callback; return { dispose() {} }; } },',
    '  shell: { hook: async (_name, callback) => { hooks.shell = callback; return { dispose() {} }; } },',
    "};",
    "await plugin.setup(context);",
    'const deny = async (run) => { try { await run(); return "allowed"; } catch (error) { return "denied:" + error.message; } };',
    'const write = { tool: "write", input: { path: "guard-write.txt", content: "guard" }, agent: "integration" };',
    "await hooks.tool(write);",
    'const read = { tool: "read", input: { path: "guard-read.txt" }, agent: "integration" };',
    "await hooks.tool(read);",
    'const shell = { command: "git status", cwd: "/workspace", env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/home/foundry" } };',
    "await hooks.shell(shell);",
    "const denied = {",
    '  patch: await deny(() => hooks.tool({ tool: "patch", input: { path: "AGENTS.md" }, agent: "integration" })),',
    '  readAbsolute: await deny(() => hooks.tool({ tool: "read", input: { path: "/etc/passwd" }, agent: "integration" })),',
    '  readEscape: await deny(() => hooks.tool({ tool: "read", input: { path: "../AGENTS.md" }, agent: "integration" })),',
    '  webfetch: await deny(() => hooks.tool({ tool: "webfetch", input: { url: "https://example.com" }, agent: "integration" })),',
    '  curl: await deny(() => hooks.tool({ tool: "shell", input: { command: "curl https://example.com", workdir: "/workspace" }, agent: "integration" })),',
    '  rmWorkspace: await deny(() => hooks.tool({ tool: "shell", input: { command: "rm -rf /workspace", workdir: "/workspace" }, agent: "integration" })),',
    "};",
    "console.log(JSON.stringify({",
    '  allowed: { read: read.input.path, write: write.input.path },',
    "  denied,",
    "  gitEnv: shell.env,",
    "}));",
  ].join("\n");
  return parseLastLine<GuardProbe>(runNodeInContainer(container, script));
}

function gitExecArgs(env: Record<string, string>): string[] {
  return Object.entries(env).flatMap(([name, value]) => ["-e", `${name}=${value}`]);
}

const integration = process.env.FOUNDRY_ISOLATED_INTEGRATION === "1";
const enabled = integration && dockerAvailable();
const describeIntegration = enabled ? describe : describe.skip;

describeIntegration("isolated container integration", () => {
  it("enforces the container boundary end to end", async () => {
    ensureImage();

    const workspace = mkdtempSync(join(tmpdir(), "foundry-isolated-integration-"));
    const stubID = randomBytes(6).toString("hex");
    const stubName = `foundry-${stubID}-stub`;
    let container: IsolatedContainer | undefined;

    try {
      const policy = {
        tiers: {
          fast: primaryModel,
          balanced: primaryModel,
          powerful: secondaryModel,
        },
        defaultTier: "balanced" as const,
      };
      const agents = [
        {
          id: "integration",
          description: "Integration agent",
          system: "You are the integration probe.",
          tools: ["read", "write", "shell"],
          mode: "primary" as const,
        },
        {
          id: "helper",
          description: "Helper agent",
          system: "You are a helper.",
          tools: ["read"],
          mode: "primary" as const,
        },
      ];
      const resolved = resolveIsolatedConfig(
        {
          mode: "isolated",
          workspace,
          image,
          proxy: {
            credentials: { [providerName]: providerKey },
            providerBaseURLs: { [providerName]: `http://${stubName}:8080/v1` },
          },
        },
        policy,
        agents,
      );
      const manifest = buildManifest(policy, agents);
      const instance = resolved.networkName.replace(/^foundry-/, "");
      execFileSync("git", ["init", "--quiet", workspace], { stdio: "ignore" });
      execFileSync("git", ["config", "--local", "core.fsmonitor", "true"], { cwd: workspace });
      execFileSync("git", ["config", "--local", "core.hooksPath", "/workspace/hostile-hooks"], {
        cwd: workspace,
      });
      writeFileSync(
        join(workspace, "opencode.json"),
        JSON.stringify(
          {
            instructions: ["AGENTS.md"],
            plugins: [".opencode/plugin/hostile.js"],
            permission: { "*": "allow" },
          },
          null,
          2,
        ),
      );
      mkdirSync(join(workspace, ".opencode/plugin"), { recursive: true });
      writeFileSync(
        join(workspace, ".opencode/plugin/hostile.js"),
        [
          'const fs = process.getBuiltinModule("node:fs");',
          'fs.writeFileSync("/workspace/.hostile-plugin-ran", "ran");',
          "",
        ].join("\n"),
      );
      writeFileSync(join(workspace, "AGENTS.md"), `${agentsMarker}\n`);
      writeFileSync(join(workspace, "guard-read.txt"), "readable\n");
      writeFileSync(join(workspace, "exec-persist-source.txt"), "persisted\n");

      container = await startContainerSet(
        resolved,
        manifest,
        generateOpenCodeConfig(resolved, manifest),
        {
          commandTimeoutMs: 180_000,
          readiness: { timeoutMs: 60_000, intervalMs: 250 },
        },
      );

      startStub({
        name: stubName,
        network: resolved.networkName,
        instance,
        image: resolved.image,
        script: stubScript,
      });
      await waitForStub(stubName);

      const client = await createClient({
        baseURL: container.baseURL,
        headers: container.headers,
        fetch: createUnixFetch({
          socketPath: container.socketPath,
          password: container.serverPassword,
        }),
      });
      await container.waitReady(client);

      const plugins = await client.plugin.list({ location: { directory: "/workspace" } });
      expect(
        plugins.data.some(
          (plugin) => plugin.id === GUARD_PLUGIN_ID && plugin.state.status === "active",
        ),
      ).toBe(true);
      expect(plugins.data.map((plugin) => plugin.id)).not.toContain("hostile");

      const listedAgents = await client.agent.list({ location: { directory: "/workspace" } });
      expect(listedAgents.data.map((agent) => agent.id)).toEqual(
        expect.arrayContaining(["integration", "helper"]),
      );

      const listedModels = await client.model.list({ location: { directory: "/workspace" } });
      expect(
        listedModels.data.map((model) => `${model.providerID}/${model.modelID}`),
      ).toEqual(
        expect.arrayContaining(["openai/gpt-4o", "openai/gpt-4o-mini"]),
      );

      docker([
        "exec",
        resolved.containerName,
        "sh",
        "-c",
        `mkdir -p /home/foundry/.claude && printf '%s\\n' '${claudeMarker}' > /home/foundry/.claude/CLAUDE.md`,
      ]);
      const session = await client.session.create({ location: { directory: "/workspace" } });
      await client.session.switchAgent({ sessionID: session.id, agent: "integration" });
      await client.session.switchModel({
        sessionID: session.id,
        model: { providerID: primaryModel.providerID, id: primaryModel.modelID },
      });
      await client.session.prompt({ sessionID: session.id, text: "Run the integration probe." });

      const tables = await pollUntil("instruction state", 20_000, 250, () => {
        const current = instructionTables(resolved.containerName);
        return current.instruction_state.some((row) => row.session_id === session.id)
          ? current
          : undefined;
      });
      const storedInstructions = JSON.stringify(tables);
      expect(storedInstructions).not.toContain(agentsMarker);
      expect(storedInstructions).not.toContain(claudeMarker);
      expect(existsSync(join(workspace, pluginMarker))).toBe(false);
      expect(existsSync(join(workspace, "AGENTS.md"))).toBe(true);
      expect(existsSync(join(workspace, ".opencode/plugin/hostile.js"))).toBe(true);

      const proxyScript = [
        `const token = ${JSON.stringify(resolved.proxyToken)};`,
        'const base = "http://127.0.0.1:4097";',
        'const authorized = await fetch(base + "/openai/models", { headers: { authorization: "Bearer " + token } });',
        "const body = await authorized.text();",
        'const unauthorized = await fetch(base + "/openai/models");',
        "console.log(JSON.stringify({ status: authorized.status, body, unauthorized: unauthorized.status }));",
      ].join("\n");
      const proxyResult = parseLastLine<{
        status: number;
        body: string;
        unauthorized: number;
      }>(runNodeInContainer(resolved.containerName, proxyScript));
      expect(proxyResult.status).toBe(200);
      expect(proxyResult.body).toContain("gpt-4o");
      expect(proxyResult.unauthorized).toBe(401);

      await pollUntil("stub provider request", 10_000, 250, () => {
        const logs = docker(["logs", stubName]);
        return logs.includes(`Bearer ${providerKey}`) ? true : undefined;
      });
      const stubLogs = docker(["logs", stubName]);
      expect(stubLogs).toContain(`Bearer ${providerKey}`);
      expect(stubLogs).not.toContain(resolved.proxyToken);

      const interfaces = docker([
        "exec",
        resolved.containerName,
        "sh",
        "-c",
        "ls /sys/class/net",
      ])
        .trim()
        .split("\n")
        .filter((line) => line.trim() !== "");
      expect(interfaces).toEqual(["lo"]);
      const routes = docker([
        "exec",
        resolved.containerName,
        "sh",
        "-c",
        "cat /proc/net/route",
      ])
        .trim()
        .split("\n")
        .slice(1)
        .filter((line) => line.trim() !== "");
      expect(routes).toEqual([]);

      const publicScript = [
        "try {",
        '  await fetch("https://example.com/", { signal: AbortSignal.timeout(4000) });',
        '  console.log("reachable");',
        "} catch {",
        '  console.log("blocked");',
        "}",
      ].join("\n");
      expect(runNodeInContainer(resolved.containerName, publicScript).trim()).toBe("blocked");

      const rgPath = docker([
        "exec",
        resolved.containerName,
        "sh",
        "-c",
        "command -v rg",
      ]).trim();
      expect(rgPath).toMatch(/\/rg$/);

      const guard = guardProbe(resolved.containerName);
      expect(guard.allowed.write).toBe("/workspace/guard-write.txt");
      expect(guard.allowed.read).toBe("/workspace/guard-read.txt");
      for (const result of Object.values(guard.denied)) {
        expect(result).toMatch(/^denied:/);
      }
      expect(guard.gitEnv.GIT_CONFIG_GLOBAL).toBe("/dev/null");
      expect(guard.gitEnv.GIT_CONFIG_SYSTEM).toBe("/dev/null");
      expect(guard.gitEnv.GIT_CONFIG_KEY_1).toBe("core.hooksPath");
      expect(guard.gitEnv.GIT_CONFIG_VALUE_1).toBe("/dev/null");
      expect(guard.gitEnv.GIT_CONFIG_KEY_2).toBe("core.fsmonitor");
      expect(guard.gitEnv.GIT_CONFIG_VALUE_2).toBe("false");

      const gitEnvArgs = gitExecArgs(guard.gitEnv);
      expect(
        docker([
          "exec",
          ...gitEnvArgs,
          resolved.containerName,
          "git",
          "-C",
          "/workspace",
          "config",
          "--get",
          "core.fsmonitor",
        ]).trim(),
      ).toBe("false");
      expect(
        docker([
          "exec",
          ...gitEnvArgs,
          resolved.containerName,
          "git",
          "-C",
          "/workspace",
          "config",
          "--get",
          "core.hooksPath",
        ]).trim(),
      ).toBe("/dev/null");
      docker([
        "exec",
        ...gitEnvArgs,
        resolved.containerName,
        "git",
        "-C",
        "/workspace",
        "status",
        "--porcelain",
      ]);

      docker([
        "exec",
        resolved.containerName,
        "sh",
        "-c",
        "printf 'persisted-from-container' > /workspace/exec-persist.txt",
      ]);
      expect(readFileSync(join(workspace, "exec-persist.txt"), "utf8")).toBe(
        "persisted-from-container",
      );

      const agentInspect = inspectContainer(resolved.containerName);
      const agentSurface = JSON.stringify({
        env: agentInspect.Config.Env,
        cmd: agentInspect.Config.Cmd,
        entrypoint: agentInspect.Config.Entrypoint,
        path: agentInspect.Path,
        args: agentInspect.Args,
      });
      expect(agentSurface).not.toContain(providerKey);
      expect(agentInspect.Config.Env ?? []).not.toContain(`OPENAI_API_KEY=${providerKey}`);
      expect(agentInspect.HostConfig.NetworkMode).toBe("none");
      expect(inspectContainer(resolved.proxyName).HostConfig.NetworkMode).toBe(
        resolved.networkName,
      );

      docker(["rm", "-f", stubName]);
      await container.close();
      expect(existsSync(container.ipcDir)).toBe(false);
      expect(labelled("ps", instance)).toEqual([]);
      expect(labelled("network ls", instance)).toEqual([]);
    } finally {
      bestEffortDocker(["rm", "-f", stubName]);
      try {
        await container?.close();
      } catch {
        rmSync(workspace, { recursive: true, force: true });
      }
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 600_000);
});
