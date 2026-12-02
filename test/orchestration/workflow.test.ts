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

  it("accepts a static or function step capability", () => {
    const staticCaps = { ...step("a", "x", "one"), capabilities: { tools: ["read"], allowShell: false } };
    const functionCaps = { ...step("b", "y", "two"), capabilities: () => ({ paths: ["/workspace"] }) };
    expect(defineWorkflow({ id: "w", steps: [staticCaps, functionCaps] })).toEqual({
      id: "w",
      steps: [staticCaps, functionCaps],
    });
  });

  it("rejects a step capability that is neither an object nor a function", () => {
    const wf = { id: "w", steps: [{ ...step("a", "x", "one"), capabilities: "read" as never }] };
    expectInvalid(() => defineWorkflow(wf));
    const arrayCaps = { id: "w", steps: [{ ...step("a", "x", "one"), capabilities: [] as never }] };
    expectInvalid(() => defineWorkflow(arrayCaps));
  });

  it("accepts a valid loop", () => {
    const wf = {
      id: "w",
      steps: [
        { id: "a", agent: "x", produces: { name: "one" }, prompt: () => "a" },
        { id: "loop", type: "loop" as const, until: () => true, maxIterations: 2, steps: [
          { id: "b", agent: "y", consumes: ["one"], produces: { name: "two" }, prompt: () => "b" },
        ] },
      ],
    };
    expect(defineWorkflow(wf)).toBe(wf);
  });

  it("rejects a loop with non-positive maxIterations", () => {
    const wf = { id: "w", steps: [{ id: "loop", type: "loop" as const, until: () => true, maxIterations: 0, steps: [{ id: "b", agent: "y", produces: { name: "two" }, prompt: () => "b" }] }] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("rejects a loop with an empty body", () => {
    const wf = { id: "w", steps: [{ id: "loop", type: "loop" as const, until: () => true, maxIterations: 1, steps: [] }] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("rejects a loop without until", () => {
    const wf = { id: "w", steps: [{ id: "loop", type: "loop" as const, maxIterations: 1, steps: [{ id: "b", agent: "y", produces: { name: "two" }, prompt: () => "b" }] } as never] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("rejects nested loops", () => {
    const wf = { id: "w", steps: [{ id: "loop", type: "loop" as const, until: () => true, maxIterations: 1, steps: [{ id: "loop2", type: "loop" as const, until: () => true, maxIterations: 1, steps: [{ id: "b", agent: "y", produces: { name: "two" }, prompt: () => "b" }] }] } as never] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("rejects duplicate ids across a loop and its body", () => {
    const wf = { id: "w", steps: [
      { id: "dup", agent: "x", produces: { name: "one" }, prompt: () => "a" },
      { id: "loop", type: "loop" as const, until: () => true, maxIterations: 1, steps: [{ id: "dup", agent: "y", produces: { name: "two" }, prompt: () => "b" }] },
    ] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("allows a loop body to shadow an outer artifact", () => {
    const wf = { id: "w", steps: [
      { id: "a", agent: "x", produces: { name: "code" }, prompt: () => "a" },
      { id: "loop", type: "loop" as const, until: () => true, maxIterations: 1, steps: [
        { id: "review", agent: "r", consumes: ["code"], produces: { name: "review" }, prompt: () => "r" },
        { id: "fix", agent: "e", consumes: ["code", "review"], produces: { name: "code" }, prompt: () => "f" },
      ] },
    ] };
    expect(defineWorkflow(wf)).toBe(wf);
  });

  it("accepts a valid parallel group", () => {
    const wf = {
      id: "w",
      steps: [
        { id: "seed", agent: "x", produces: { name: "code" }, prompt: () => "s" },
        { id: "panel", type: "parallel" as const, steps: [
          { id: "a", agent: "ra", consumes: ["code"], produces: { name: "fa" }, prompt: () => "a" },
          { id: "b", agent: "rb", consumes: ["code"], produces: { name: "fb" }, prompt: () => "b" },
        ] },
      ],
    };
    expect(defineWorkflow(wf)).toBe(wf);
  });

  it("rejects a parallel group with an empty body", () => {
    expectInvalid(() => defineWorkflow({ id: "w", steps: [{ id: "panel", type: "parallel" as const, steps: [] }] }));
  });

  it("rejects nested nodes inside a parallel group", () => {
    const wf = { id: "w", steps: [{ id: "panel", type: "parallel" as const, steps: [
      { id: "l", type: "loop" as const, until: () => true, maxIterations: 1, steps: [{ id: "x", agent: "a", produces: { name: "n" }, prompt: () => "x" }] },
    ] }] };
    expectInvalid(() => defineWorkflow(wf as never));
  });

  it("rejects parallel nested inside a loop", () => {
    const wf = { id: "w", steps: [
      { id: "l", type: "loop" as const, until: () => true, maxIterations: 1, steps: [
        { id: "p", type: "parallel" as const, steps: [
          { id: "a", agent: "x", produces: { name: "fa" }, prompt: () => "a" },
        ] },
      ] },
    ] };
    expectInvalid(() => defineWorkflow(wf as never));
  });

  it("rejects parallel nested inside a parallel group", () => {
    const wf = { id: "w", steps: [
      { id: "p", type: "parallel" as const, steps: [
        { id: "q", type: "parallel" as const, steps: [
          { id: "a", agent: "x", produces: { name: "fa" }, prompt: () => "a" },
        ] },
      ] },
    ] };
    expectInvalid(() => defineWorkflow(wf as never));
  });

  it("rejects duplicate branch artifacts in a parallel group", () => {
    const wf = { id: "w", steps: [{ id: "panel", type: "parallel" as const, steps: [
      { id: "a", agent: "ra", produces: { name: "dup" }, prompt: () => "a" },
      { id: "b", agent: "rb", produces: { name: "dup" }, prompt: () => "b" },
    ] }] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("rejects a parallel branch that shadows a prior artifact", () => {
    const wf = { id: "w", steps: [
      { id: "seed", agent: "x", produces: { name: "code" }, prompt: () => "s" },
      { id: "panel", type: "parallel" as const, steps: [
        { id: "a", agent: "ra", produces: { name: "code" }, prompt: () => "a" },
      ] },
    ] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("rejects a parallel branch consuming a sibling branch output", () => {
    const wf = { id: "w", steps: [{ id: "panel", type: "parallel" as const, steps: [
      { id: "a", agent: "ra", produces: { name: "fa" }, prompt: () => "a" },
      { id: "b", agent: "rb", consumes: ["fa"], produces: { name: "fb" }, prompt: () => "b" },
    ] }] };
    expectInvalid(() => defineWorkflow(wf));
  });
});
