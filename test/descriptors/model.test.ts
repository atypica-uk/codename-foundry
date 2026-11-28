import { describe, expect, it } from "vitest";
import {
  defineModelPolicy,
  resolveModel,
  type ModelPolicy,
} from "../../src/descriptors/model";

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
});

describe("defineModelPolicy", () => {
  it("accepts a valid policy", () => {
    expect(defineModelPolicy(policy)).toEqual(policy);
  });

  it("throws INVALID_DESCRIPTOR on a bad tier key", () => {
    expect(() =>
      defineModelPolicy({ tiers: { fast: { providerID: "a", modelID: "b" } }, defaultTier: "fast" }),
    ).toThrowError(/Invalid/);
  });
});
