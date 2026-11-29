import { describe, expect, it } from "vitest";
import {
  defineModelPolicy,
  resolveModel,
  type ModelPolicy,
} from "../../src/descriptors/model";
import { FoundryError } from "../../src/runtime/errors";

const policy: ModelPolicy = {
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "big" },
  },
  defaultTier: "balanced",
};

describe("resolveModel", () => {
  it("returns the default tier when ref is undefined", () => {
    expect(resolveModel(undefined, policy)).toEqual(policy.tiers.balanced);
  });

  it("resolves a tier ref", () => {
    expect(resolveModel({ tier: "fast" }, policy)).toEqual(policy.tiers.fast);
  });

  it("passes through an explicit ref", () => {
    expect(resolveModel({ providerID: "openai", modelID: "gpt-4o" }, policy)).toEqual({
      providerID: "openai",
      modelID: "gpt-4o",
    });
  });

  it("returns a copy so callers cannot mutate the policy", () => {
    const resolved = resolveModel({ tier: "fast" }, policy);
    resolved.modelID = "mutated";
    expect(policy.tiers.fast.modelID).toBe("llama3.2");
  });
});

describe("defineModelPolicy", () => {
  it("accepts a valid policy", () => {
    expect(defineModelPolicy(policy)).toEqual(policy);
  });

  it("throws INVALID_DESCRIPTOR when a tier is missing", () => {
    try {
      defineModelPolicy({ tiers: { fast: { providerID: "a", modelID: "b" } }, defaultTier: "fast" });
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(FoundryError);
      expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    }
  });
});
