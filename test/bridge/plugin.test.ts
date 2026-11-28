import { describe, expect, it } from "vitest";
import {
  createBridgePlugin,
  type BridgeAgentEditor,
  type BridgeContext,
  type BridgeModelEditor,
  type BridgeToolEditor,
} from "../../src/bridge/plugin";
import { buildBridgePlan } from "../../src/bridge/plan";
import { defineAgent } from "../../src/descriptors/agent";
import { defineTool } from "../../src/descriptors/tool";

const policy = {
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "big" },
  },
  defaultTier: "balanced" as const,
};

function fakeContext() {
  const agents: Record<string, unknown> = {};
  const tools: Array<{ name: string }> = [];
  let defaultModel: { providerID: string; modelID: string } | undefined;

  const agentEditor: BridgeAgentEditor = {
    list: () => Object.values(agents),
    default: () => {},
    update: (id, update, seed) => {
      const agent = (agents[id] ??= seed ?? {});
      update(agent as never);
    },
  };
  const toolEditor: BridgeToolEditor = {
    list: () => tools,
    namespace: () => {},
    add: (tool) => {
      tools.push(tool as { name: string });
    },
  };
  const modelEditor: BridgeModelEditor = {
    list: () => [],
    default: {
      set: (providerID, modelID) => {
        defaultModel = { providerID, modelID };
      },
    },
  };

  const ctx: BridgeContext = {
    agent: { ...agentEditor, transform: async (cb) => cb(agentEditor) },
    tool: { ...toolEditor, transform: async (cb) => cb(toolEditor) },
    model: { ...modelEditor, transform: async (cb) => cb(modelEditor) },
  };
  return { ctx, agents, tools, getDefaultModel: () => defaultModel };
}

describe("createBridgePlugin", () => {
  it("registers each agent as an OpenCode agent", async () => {
    const agents = [defineAgent({ id: "architect", description: "d", system: "S", tools: ["read"] })];
    const plan = buildBridgePlan({ modelPolicy: policy, agents }, agents);
    const { ctx, agents: registered } = fakeContext();

    await createBridgePlugin(plan).setup(ctx);

    const architect = registered.architect as { description: string; system: string };
    expect(architect.description).toBe("d");
    expect(architect.system).toBe("S");
    expect((registered.architect as { model: unknown }).model).toEqual({
      providerID: "anthropic",
      id: "claude-sonnet-4",
    });
  });

  it("registers custom tools", async () => {
    const scan = defineTool({
      name: "security_scan",
      description: "scan",
      input: { type: "object" },
      execute: async () => ({ content: "ok" }),
    });
    const plan = buildBridgePlan({ modelPolicy: policy, tools: [scan] }, []);
    const { ctx, tools } = fakeContext();

    await createBridgePlugin(plan).setup(ctx);
    expect(tools.map((t) => t.name)).toEqual(["security_scan"]);
  });

  it("sets the default model from the policy default tier", async () => {
    const plan = buildBridgePlan({ modelPolicy: policy }, []);
    const { ctx, getDefaultModel } = fakeContext();

    await createBridgePlugin(plan).setup(ctx);
    expect(getDefaultModel()).toEqual({ providerID: "anthropic", modelID: "claude-sonnet-4" });
  });
});
