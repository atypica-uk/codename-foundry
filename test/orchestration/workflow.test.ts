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

function expectInvalid(fn: () => unknown): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(FoundryError);
    expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    return;
  }
  throw new Error("expected defineWorkflow to throw");
}

describe("defineWorkflow", () => {
  it("returns the descriptor unchanged for a valid workflow", () => {
    const wf = { id: "w", steps: [step("a", "agent-a", "art-a"), step("b", "agent-b", "art-b", ["art-a"])] };
    expect(defineWorkflow(wf)).toBe(wf);
  });

  it("throws INVALID_DESCRIPTOR for duplicate step ids", () => {
    const wf = { id: "w", steps: [step("a", "x", "one"), step("a", "y", "two")] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("throws INVALID_DESCRIPTOR for duplicate artifact names", () => {
    const wf = { id: "w", steps: [step("a", "x", "dup"), step("b", "y", "dup")] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("throws INVALID_DESCRIPTOR when a step consumes an artifact not produced earlier", () => {
    const wf = { id: "w", steps: [step("a", "x", "one", ["missing"]), step("b", "y", "two")] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("throws INVALID_DESCRIPTOR when a step entry is not an object", () => {
    const wf = { id: "w", steps: [null as never] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("throws INVALID_DESCRIPTOR when output references an unknown artifact", () => {
    const wf = { id: "w", steps: [step("a", "x", "one")], output: "nope" };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("throws INVALID_DESCRIPTOR when there are no steps", () => {
    expectInvalid(() => defineWorkflow({ id: "w", steps: [] }));
  });

  it("rejects a non-function when", () => {
    const wf = { id: "w", steps: [{ ...step("a", "x", "one"), when: 123 as never }] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("accepts a function when", () => {
    const wf = { id: "w", steps: [{ ...step("a", "x", "one"), when: () => true }] };
    expect(defineWorkflow(wf)).toBe(wf);
  });
});
