import { describe, expect, it } from "vitest";
import { buildBridgePlan, validateToolReferences } from "../../src/bridge/plan";
import { defineAgent } from "../../src/descriptors/agent";
import { defineTool } from "../../src/descriptors/tool";
import { FoundryError } from "../../src/runtime/errors";

const policy = {
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "big" },
  },
  defaultTier: "balanced" as const,
};

const scan = defineTool({
  name: "security_scan",
  description: "scan",
  input: { type: "object" },
  execute: async () => ({ content: "ok" }),
});

describe("buildBridgePlan", () => {
  it("collects agents, tools and policy", () => {
    const agents = [defineAgent({ id: "a", description: "d", system: "s" })];
    const plan = buildBridgePlan({ modelPolicy: policy, agents, tools: [scan] }, agents);
    expect(plan.agents).toHaveLength(1);
    expect(plan.tools).toEqual([scan]);
    expect(plan.policy).toBe(policy);
  });
});

describe("validateToolReferences", () => {
  it("allows built-in tool names (pass-through)", () => {
    const plan = buildBridgePlan({ modelPolicy: policy }, [
      defineAgent({ id: "a", description: "d", system: "s", tools: ["read", "bash"] }),
    ]);
    expect(() => validateToolReferences(plan)).not.toThrow();
  });

  it("allows a reference to a registered custom tool by bare name", () => {
    const plan = buildBridgePlan({ modelPolicy: policy, tools: [scan] }, [
      defineAgent({ id: "a", description: "d", system: "s", tools: ["security_scan"] }),
    ]);
    expect(() => validateToolReferences(plan)).not.toThrow();
  });

  it("throws INVALID_DESCRIPTOR on duplicate custom tool names", () => {
    const plan = buildBridgePlan({ modelPolicy: policy, tools: [scan, scan] }, []);
    try {
      validateToolReferences(plan);
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(FoundryError);
      expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    }
  });
});
