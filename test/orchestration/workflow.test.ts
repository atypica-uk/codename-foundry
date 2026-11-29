import { describe, expect, it } from "vitest";
import { defineWorkflow } from "../../src/orchestration/workflow";
import { FoundryError } from "../../src/runtime/errors";

const step = (id: string, agent: string, produces: string, consumes?: string[]) => ({
  id,
  agent,
  consumes,
  produces: { name: produces },
  prompt: () => "do the thing",
});

describe("defineWorkflow", () => {
  it("returns the descriptor unchanged for a valid workflow", () => {
    const wf = { id: "w", steps: [step("a", "agent-a", "art-a"), step("b", "agent-b", "art-b", ["art-a"])] };
    expect(defineWorkflow(wf)).toBe(wf);
  });

  it("throws INVALID_DESCRIPTOR for duplicate step ids", () => {
    const wf = { id: "w", steps: [step("a", "x", "one"), step("a", "y", "two")] };
    expect(() => defineWorkflow(wf)).toThrowError(FoundryError);
  });

  it("throws INVALID_DESCRIPTOR for duplicate artifact names", () => {
    const wf = { id: "w", steps: [step("a", "x", "dup"), step("b", "y", "dup")] };
    expect(() => defineWorkflow(wf)).toThrowError(FoundryError);
  });

  it("throws when a step consumes an artifact not produced earlier", () => {
    const wf = { id: "w", steps: [step("a", "x", "one", ["missing"]), step("b", "y", "two")] };
    try {
      defineWorkflow(wf);
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(FoundryError);
      expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("throws when output references an unknown artifact", () => {
    const wf = { id: "w", steps: [step("a", "x", "one")], output: "nope" };
    expect(() => defineWorkflow(wf)).toThrowError(FoundryError);
  });

  it("throws when there are no steps", () => {
    expect(() => defineWorkflow({ id: "w", steps: [] })).toThrowError(FoundryError);
  });
});
