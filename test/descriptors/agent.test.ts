import { describe, expect, it } from "vitest";
import { defineAgent } from "../../src/descriptors/agent";
import { FoundryError } from "../../src/runtime/errors";

const valid = {
  id: "architect",
  description: "Turns an idea into a design plan",
  system: "You are the Architect.",
  model: { tier: "powerful" as const },
  tools: ["read", "grep"],
  mode: "primary" as const,
};

describe("defineAgent", () => {
  it("returns the descriptor for valid input", () => {
    expect(defineAgent(valid)).toEqual(valid);
  });

  it("rejects an invalid id with INVALID_DESCRIPTOR", () => {
    try {
      defineAgent({ ...valid, id: "Architect XYZ" });
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(FoundryError);
      expect((err as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("rejects unknown fields (strict)", () => {
    expect(() => defineAgent({ ...valid, extra: true })).toThrowError(/Invalid/);
  });
});
