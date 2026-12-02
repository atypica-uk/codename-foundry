import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { connect as netConnect, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GUARD_PLUGIN_ID } from "../../isolated/src/guard";
import {
  AGENT_PROXY_PORT,
  AGENT_SERVER_PORT,
  CURATED_CONFIG_DIRECTORY,
  DEFAULT_DATABASE_PATH,
  PROXY_SOCKET_PATH,
  SERVER_SOCKET_PATH,
  createAgentServerOptions,
  resolveConfigContent,
  resolveServerPassword,
  startRelayPair,
} from "../../isolated/src/server";
import { DEFAULT_PROXY_SOCKET } from "../../isolated/src/proxy";
import { resolveIsolatedConfig } from "../../src/runtime/isolated/config";
import { generateOpenCodeConfig } from "../../src/runtime/isolated/configFile";
import { startContainerSet, waitForReadiness } from "../../src/runtime/isolated/container";
import type { ReadinessClient } from "../../src/runtime/isolated/executor";
import { buildManifest } from "../../src/runtime/isolated/manifest";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const isolatedRoot = join(repoRoot, "isolated");

interface LocationList<T> {
  data: T[];
}

let imageRoot: string;
let buildRoot: string;

beforeAll(() => {
  imageRoot = mkdtempSync(join(tmpdir(), "foundry-image-"));
  buildRoot = join(imageRoot, "build");
  execFileSync(
    process.execPath,
    [
      join(repoRoot, "node_modules/typescript/bin/tsc"),
      "-p",
      join(isolatedRoot, "tsconfig.json"),
      "--outDir",
      buildRoot,
    ],
    { cwd: repoRoot, stdio: "pipe" },
  );
  mkdirSync(join(imageRoot, "opt/foundry"), { recursive: true });
  copyFileSync(
    join(isolatedRoot, "src/guard/package.json"),
    join(buildRoot, "guard/package.json"),
  );
  execFileSync("cp", ["-R", join(buildRoot, "guard"), join(imageRoot, "opt/foundry/guard")]);
  mkdirSync(join(buildRoot, "plugins/guard"), { recursive: true });
  copyFileSync(
    join(isolatedRoot, "src/plugins/guard/package.json"),
    join(buildRoot, "plugins/guard/package.json"),
  );
  copyFileSync(
    join(isolatedRoot, "src/plugins/guard/index.js"),
    join(buildRoot, "plugins/guard/index.js"),
  );
  mkdirSync(join(imageRoot, "opt/foundry/plugins"), { recursive: true });
  execFileSync("cp", [
    "-R",
    join(buildRoot, "plugins/guard"),
    join(imageRoot, "opt/foundry/plugins/guard"),
  ]);
});

afterAll(() => {
  rmSync(imageRoot, { recursive: true, force: true });
});

describe("agent server entrypoint", () => {
  it("passes project, claude, curated directory and models.fetch options", () => {
    const options = createAgentServerOptions({
      FOUNDRY_PASSWORD: "server-password",
      FOUNDRY_CONFIG_CONTENT: JSON.stringify({ agents: {}, mcp: {} }),
    });

    expect(options.hostname).toBe("127.0.0.1");
    expect(options.port).toBe(AGENT_SERVER_PORT);
    expect(options.database.path).toBe(DEFAULT_DATABASE_PATH);
    expect(options.models.fetch).toBe(false);
    expect(options.config.project).toBe(false);
    expect(options.config.claude).toBe(false);
    expect(options.config.directory).toBe(CURATED_CONFIG_DIRECTORY);
    expect(options.config.content).toBe(JSON.stringify({ agents: {}, mcp: {} }));
  });

  it("reads the password from a mounted file and the config from a mounted path", () => {
    const root = mkdtempSync(join(tmpdir(), "foundry-server-env-"));
    const passwordFile = join(root, "password");
    const configFile = join(root, "opencode.json");
    writeFileSync(passwordFile, "file-password\n", { mode: 0o600 });
    writeFileSync(configFile, '{"agents":{}}');

    try {
      expect(
        resolveServerPassword({ FOUNDRY_PASSWORD_FILE: passwordFile }),
      ).toBe("file-password");
      expect(resolveConfigContent({ FOUNDRY_CONFIG: configFile })).toBe('{"agents":{}}');
      expect(
        resolveConfigContent({ FOUNDRY_CONFIG_CONTENT: '{"mcp":{}}' }),
      ).toBe('{"mcp":{}}');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails without a password or config", () => {
    expect(() => resolveServerPassword({})).toThrow();
    expect(() => resolveConfigContent({})).toThrow();
  });

  it("uses the documented relay and proxy socket paths", () => {
    expect(AGENT_SERVER_PORT).toBe(4096);
    expect(AGENT_PROXY_PORT).toBe(4097);
    expect(SERVER_SOCKET_PATH).toBe("/run/foundry/server.sock");
    expect(PROXY_SOCKET_PATH).toBe("/run/foundry/proxy.sock");
    expect(DEFAULT_PROXY_SOCKET).toBe("/run/foundry/proxy.sock");
    expect(CURATED_CONFIG_DIRECTORY).toBe("/opt/foundry/config/curated");
  });
});

describe("relays", () => {
  it("bridges the host Unix server socket and the loopback proxy port", async () => {
    const root = mkdtempSync(join(tmpdir(), "foundry-relay-"));
    const upstreamServer = createNetServer((socket) => socket.pipe(socket));
    const proxyServer = createNetServer((socket) => socket.pipe(socket));
    const serverSocket = join(root, "server.sock");
    const proxySocket = join(root, "proxy.sock");
    const serverPort = await new Promise<number>((resolve) => {
      upstreamServer.listen(0, "127.0.0.1", () => {
        const address = upstreamServer.address();
        if (typeof address === "object" && address !== null) resolve(address.port);
      });
    });
    const proxyPort = await new Promise<number>((resolve, reject) => {
      const probe = createNetServer();
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", () => {
        const address = probe.address();
        if (typeof address === "object" && address !== null) {
          const port = address.port;
          probe.close(() => resolve(port));
        }
      });
    });
    await new Promise<void>((resolve) => proxyServer.listen(proxySocket, () => resolve()));
    const relays = await startRelayPair({
      serverSocket,
      proxySocket,
      serverPort,
      proxyPort,
      connectAttempts: 10,
      connectIntervalMs: 10,
    });

    try {
      const throughServer = await roundTrip(
        netConnect(serverSocket),
        "server-relay",
      );
      expect(throughServer).toBe("server-relay");

      const throughProxy = await roundTrip(
        netConnect({ port: proxyPort, host: "127.0.0.1" }),
        "proxy-relay",
      );
      expect(throughProxy).toBe("proxy-relay");
    } finally {
      await relays.close();
      await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function roundTrip(socket: import("node:net").Socket, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    socket.on("error", reject);
    socket.once("data", (data) => {
      resolve(data.toString());
      socket.destroy();
    });
    socket.write(payload);
  });
}

describe("isolated image", () => {
  it("pins the server, effect and npm build", () => {
    const pkg = JSON.parse(readFileSync(join(isolatedRoot, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      scripts: Record<string, string>;
    };
    const dockerfile = readFileSync(join(isolatedRoot, "Dockerfile"), "utf8");

    expect(pkg.dependencies["@opencode/server"]).toBe("2.4.2");
    expect(pkg.dependencies.effect).toBe("4.1.0");
    expect(pkg.scripts.build).toContain("tsc -p tsconfig.json");
    expect(dockerfile).toContain("FROM node:24-bookworm-slim");
    expect(dockerfile).toMatch(/npm ci|npm install/);
    expect(dockerfile).toContain("git");
  });

  it("copies both the guard policy and plugin trees into the image", () => {
    const dockerfile = readFileSync(join(isolatedRoot, "Dockerfile"), "utf8");

    expect(dockerfile).toContain("/build/dist/guard /opt/foundry/guard");
    expect(dockerfile).toContain("/build/dist/plugins/guard /opt/foundry/plugins/guard");
    expect(dockerfile).toContain("/opt/foundry/config/curated");
    expect(dockerfile).toContain("ARG FOUNDRY_UID");
    expect(dockerfile).toContain("ARG FOUNDRY_GID");
    expect(dockerfile).toContain("USER foundry");
    expect(dockerfile).toContain("FOUNDRY_ROLE=agent");
  });

  it("loads the copied guard package entry with the expected id", async () => {
    const entry = (await import(
      pathToFileURL(join(imageRoot, "opt/foundry/plugins/guard/index.js")).href
    )) as {
      default: { id: string; setup: unknown };
    };

    expect(entry.default.id).toBe(GUARD_PLUGIN_ID);
    expect(entry.default.id).toBe("foundry.guard");
    expect(typeof entry.default.setup).toBe("function");
  });

  it("adds the isolated-image mise task", () => {
    const mise = readFileSync(join(repoRoot, "mise.toml"), "utf8");
    const block = /\[tasks\.isolated-image\]\n([\s\S]*?)(?=\n\[|$)/.exec(mise)?.[1] ?? "";

    expect(block).toContain("docker build");
    expect(block).toContain("isolated/Dockerfile");
    expect(block).toContain("foundry/isolated:dev");
    expect(block).toContain("build-isolated");
  });

  it("ignores local build output in the Docker context", () => {
    const ignore = readFileSync(join(isolatedRoot, ".dockerignore"), "utf8");
    expect(ignore.split("\n")).toEqual(expect.arrayContaining(["node_modules", "dist"]));
  });
});

const integration = process.env.FOUNDRY_ISOLATED_INTEGRATION === "1";
const describeIntegration = integration ? describe : describe.skip;

function unixJSON(
  socketPath: string,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ socketPath, path, method: "GET", headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        try {
          resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) as unknown });
        } catch {
          resolve({ status: response.statusCode ?? 0, body: text });
        }
      });
    });
    request.on("error", reject);
    request.end();
  });
}

function readinessClient(
  socketPath: string,
  headers: Record<string, string>,
): ReadinessClient {
  const query = "?location%5Bdirectory%5D=%2Fworkspace";
  return {
    agent: {
      list: async () =>
        (await unixJSON(socketPath, `/api/agent${query}`, headers)).body as LocationList<{
          id: string;
        }>,
    },
    plugin: {
      list: async () =>
        (await unixJSON(socketPath, `/api/plugin${query}`, headers)).body as LocationList<{
          id?: string;
          state: { status: "active" | "failed" };
        }>,
    },
    model: {
      list: async () =>
        (await unixJSON(socketPath, `/api/model${query}`, headers)).body as LocationList<{
          providerID: string;
          modelID: string;
        }>,
    },
  } satisfies ReadinessClient;
}

describeIntegration("isolated image smoke", () => {
  it("starts the generated server with Basic auth and the guard active", async () => {
    execFileSync(
      "docker",
      ["build", "-f", join(isolatedRoot, "Dockerfile"), isolatedRoot, "-t", "foundry/isolated:dev"],
      { stdio: "inherit", timeout: 900_000 },
    );

    const workspace = mkdtempSync(join(tmpdir(), "foundry-smoke-workspace-"));
    const model = { providerID: "openai", modelID: "gpt-4o" };
    const policy = {
      tiers: { fast: model, balanced: model, powerful: model },
      defaultTier: "balanced" as const,
    };
    const agents = [
      {
        id: "smoke",
        description: "Smoke agent",
        system: "Reply with the requested text.",
        tools: ["read"],
        mode: "primary" as const,
      },
    ];
    const resolved = resolveIsolatedConfig(
      {
        mode: "isolated",
        workspace,
        image: "foundry/isolated:dev",
        proxy: { credentials: { openai: "smoke-key" } },
      },
      policy,
      agents,
    );
    const manifest = buildManifest(policy, agents);
    const container = await startContainerSet(
      resolved,
      manifest,
      generateOpenCodeConfig(resolved, manifest),
      { commandTimeoutMs: 180_000 },
    );

    try {
      const client = readinessClient(container.socketPath, container.headers);
      await waitForReadiness(client, manifest, { timeoutMs: 60_000, intervalMs: 250 });

      const info = await unixJSON(container.socketPath, "/api/info", container.headers);
      expect(info.status).toBe(200);

      const agentsList = (await client.agent.list({ location: { directory: "/workspace" } })) as LocationList<{
        id: string;
      }>;
      const agentIDs = agentsList.data?.map((agent) => agent.id) ?? [];
      expect(agentIDs).toEqual(expect.arrayContaining(["smoke"]));

      const plugins = (await client.plugin.list({
        location: { directory: "/workspace" },
      })) as LocationList<{ id?: string; state: { status: string } }>;
      expect(
        plugins.data?.some(
          (plugin) => plugin.id === GUARD_PLUGIN_ID && plugin.state.status === "active",
        ),
      ).toBe(true);

      const models = (await client.model.list({
        location: { directory: "/workspace" },
      })) as LocationList<{ providerID: string; modelID: string }>;
      expect(
        models.data?.map((entry) => `${entry.providerID}/${entry.modelID}`),
      ).toEqual(expect.arrayContaining(["openai/gpt-4o"]));
    } finally {
      await container.close();
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 900_000);
});
