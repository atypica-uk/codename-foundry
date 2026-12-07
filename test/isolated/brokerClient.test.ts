import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrokeredTool } from "../../src/plugins/contract";
import {
  createBrokerSessionRegistry,
  startBrokerServer,
  type RunningBrokerServer,
} from "../../src/runtime/isolated/broker";
import {
  BROKER_PLUGIN_ID,
  createBrokerPlugin,
  type BrokerPluginContext,
} from "../../isolated/src/broker/client";

const SHORT_TMP = realpathSync("/tmp");
const roots: string[] = [];
const servers: RunningBrokerServer[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(SHORT_TMP, "foundry-broker-client-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close().catch(() => undefined);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface TestToolInfo {
  name: string;
  description: string;
  execute(input: unknown, context: unknown): Promise<Record<string, unknown>>;
}

interface Editor {
  tools: Map<string, TestToolInfo>;
  namespaces: string[];
}

function makeContext(): { context: BrokerPluginContext; editor: Editor } {
  const editor: Editor = { tools: new Map(), namespaces: [] };
  return {
    editor,
    context: {
      tool: {
        async transform(callback) {
          callback({
            namespace(namespace) {
              editor.namespaces.push(namespace.name);
            },
            add(tool) {
              editor.tools.set(tool.name, tool as unknown as TestToolInfo);
            },
          });
          return { dispose() {} };
        },
      },
    },
  };
}

async function setup(
  tools: BrokeredTool[],
  manifestTools: Array<Record<string, unknown>>,
) {
  const root = makeRoot();
  const socketPath = path.join(root, "broker.sock");
  const token = "broker-token";
  const tokenPath = path.join(root, "broker-token");
  const manifestPath = path.join(root, "broker-tools.json");
  writeFileSync(tokenPath, token);
  writeFileSync(manifestPath, JSON.stringify({ tools: manifestTools }));

  const sessions = createBrokerSessionRegistry();
  sessions.register("ses_1", {
    runID: "run_1",
    agentID: "worker",
    tools: tools.map((tool) => tool.name),
  });
  const server = await startBrokerServer({ socketPath, token, tools, sessions });
  servers.push(server);

  const plugin = createBrokerPlugin({ socketPath, tokenPath, manifestPath });
  return { plugin, token };
}

function toolContext(progress: (update: Record<string, unknown>) => Promise<void>): unknown {
  return {
    signal: new AbortController().signal,
    sessionID: "ses_1",
    id: "call_1",
    progress,
  };
}

describe("broker client plugin", () => {
  it("loads the manifest, registers a namespace and calls the host", async () => {
    const progress: string[] = [];
    const { plugin } = await setup(
      [
        {
          name: "lookup",
          description: "Look up documentation.",
          input: { type: "object" },
          namespace: "docs",
          execute: async (input, context) => {
            context.progress("working");
            return { content: JSON.stringify(input) };
          },
        },
      ],
      [
        {
          name: "lookup",
          description: "Look up documentation.",
          input: { type: "object" },
          namespace: "docs",
          timeoutMs: 5_000,
        },
      ],
    );
    const { context, editor } = makeContext();
    await plugin.setup(context);

    expect(plugin.id).toBe(BROKER_PLUGIN_ID);
    expect(editor.namespaces).toEqual(["docs"]);
    const tool = editor.tools.get("lookup");
    expect(tool?.description).toBe("Look up documentation.");

    const result = await tool!.execute(
      { query: "foundry" },
      toolContext(async (update) => {
        progress.push(String(update.status));
      }),
    );
    expect(result.content).toBe('{"query":"foundry"}');
    expect(progress).toEqual(["working"]);
  });

  it("returns an isError result as completed metadata", async () => {
    const { plugin } = await setup(
      [
        {
          name: "lookup",
          description: "d",
          input: { type: "object" },
          execute: async () => ({ content: "missing", isError: true }),
        },
      ],
      [{ name: "lookup", description: "d", input: { type: "object" } }],
    );
    const { context, editor } = makeContext();
    await plugin.setup(context);

    const result = await editor.tools.get("lookup")!.execute({}, toolContext(async () => {}));
    expect(result).toEqual({ content: "missing", metadata: { isError: true } });
  });

  it("throws the host error message for a failed call", async () => {
    const { plugin } = await setup(
      [
        {
          name: "lookup",
          description: "d",
          input: { type: "object" },
          execute: async () => {
            throw new Error("kaboom");
          },
        },
      ],
      [{ name: "lookup", description: "d", input: { type: "object" } }],
    );
    const { context, editor } = makeContext();
    await plugin.setup(context);

    await expect(
      editor.tools.get("lookup")!.execute({}, toolContext(async () => {})),
    ).rejects.toThrow(/kaboom/);
  });

  it("does not register tools when the manifest is empty", async () => {
    const { plugin } = await setup([], []);
    const { context, editor } = makeContext();
    await plugin.setup(context);
    expect(editor.tools.size).toBe(0);
  });

  it("fails setup when the manifest or token is missing", async () => {
    const root = makeRoot();
    const plugin = createBrokerPlugin({
      socketPath: path.join(root, "broker.sock"),
      tokenPath: path.join(root, "missing-token"),
      manifestPath: path.join(root, "missing-manifest.json"),
    });
    const { context } = makeContext();
    await expect(plugin.setup(context)).rejects.toThrow(/not readable/);
  });
});
