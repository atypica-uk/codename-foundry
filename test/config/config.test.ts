import { describe, expect, it } from "vitest";
import { defineConfig } from "../../src/config/config";
import { defineAgent } from "../../src/descriptors/agent";

const policy = {
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "big" },
  },
  defaultTier: "balanced" as const,
};

describe("defineConfig", () => {
  it("returns the config unchanged", () => {
    const config = defineConfig({ modelPolicy: policy, agents: "./agents", runtime: { mode: "embedded" } });
    expect(config.modelPolicy).toBe(policy);
    expect(config.agents).toBe("./agents");
  });

  it("accepts an array of agents", () => {
    const agents = [defineAgent({ id: "a", description: "d", system: "s" })];
    expect(defineConfig({ modelPolicy: policy, agents }).agents).toEqual(agents);
  });
});
