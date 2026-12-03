import { describe, expect, it } from "vitest";
import { z } from "zod";
import { streamWorkflow, runWorkflow } from "../../src/orchestration/run";
import { defineWorkflow } from "../../src/orchestration/workflow";
import { defineAgent } from "../../src/descriptors/agent";
import { FoundryError } from "../../src/runtime/errors";
import type { Foundry } from "../../src/runtime/foundry";
import type { FoundryEvent } from "../../src/runtime/events";
import type { CapabilitySet } from "../../src/runtime/capabilities";
import type { WorkflowEvent } from "../../src/orchestration/events";

function completed(output: string): FoundryEvent[] {
  return [
    { type: "text.delta", text: output },
    { type: "run.completed", result: { runID: "r", sessionID: "ses", output, status: "completed" } },
  ];
}

function fakeFoundry(scripts: Record<string, FoundryEvent[]>) {
  const prompts: Record<string, string> = {};
  const capabilities: Record<string, CapabilitySet | undefined> = {};
  const agents = new Map(
    Object.keys(scripts).map((id) => [id, defineAgent({ id, description: "d", system: "s" })]),
  );
  const foundry: Foundry = {
    mode: "embedded",
    agents,
    run: async () => {
      throw new Error("not used");
    },
    stream: (agent, input) => {
      const id = String(agent);
      prompts[id] = input.prompt;
      capabilities[id] = input.capabilities;
      const events = scripts[id] ?? [];
      return (async function* () {
        for (const event of events) yield event;
      })();
    },
    close: async () => {},
  };
  return { foundry, prompts, capabilities };
}

describe("streamWorkflow", () => {
  it("runs steps in order and produces artifacts", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "do a" },
        { id: "b", agent: "agent-b", consumes: ["one"], produces: { name: "two" }, prompt: () => "do b" },
      ],
    });
    const { foundry } = fakeFoundry({ "agent-a": completed("A"), "agent-b": completed("B") });

    const types: string[] = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      types.push(event.type);
      if (event.type === "workflow.completed") result = event.result;
    }

    expect(types).toEqual([
      "workflow.started",
      "step.started",
      "step.event",
      "step.event",
      "step.completed",
      "step.started",
      "step.event",
      "step.event",
      "step.completed",
      "workflow.completed",
    ]);
    expect(result?.status).toBe("completed");
    expect(result?.artifacts).toEqual({ one: "A", two: "B" });
    expect(result?.output).toBe("B");
  });

  it("passes consumed artifacts into the next step's prompt", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "do a" },
        {
          id: "b",
          agent: "agent-b",
          consumes: ["one"],
          produces: { name: "two" },
          prompt: ({ artifacts }) => `got:${String(artifacts.one)}`,
        },
      ],
    });
    const { foundry, prompts } = fakeFoundry({ "agent-a": completed("A"), "agent-b": completed("B") });

    await runWorkflow(foundry, workflow, { prompt: "go" });
    expect(prompts["agent-b"]).toBe("got:A");
  });

  it("resolves a declared output name and an array of names", async () => {
    const steps = [
      { id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" },
      { id: "b", agent: "agent-b", produces: { name: "two" }, prompt: () => "b" },
    ];
    const { foundry } = fakeFoundry({ "agent-a": completed("A"), "agent-b": completed("B") });

    const named = await runWorkflow(foundry, defineWorkflow({ id: "w", steps, output: "one" }), { prompt: "go" });
    expect(named.output).toBe("A");

    const multi = await runWorkflow(foundry, defineWorkflow({ id: "w", steps, output: ["one", "two"] }), { prompt: "go" });
    expect(multi.output).toEqual({ one: "A", two: "B" });
  });

  it("skips a step whose when predicate is false", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a", when: () => false },
      ],
    });
    const { foundry } = fakeFoundry({ "agent-a": completed("A") });

    const types: string[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) types.push(event.type);

    expect(types).toEqual(["workflow.started", "step.skipped", "workflow.completed"]);
  });

  it("runs a step whose when predicate is true", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a", when: () => true },
      ],
    });
    const { foundry } = fakeFoundry({ "agent-a": completed("A") });
    const result = await runWorkflow(foundry, workflow, { prompt: "go" });
    expect(result.artifacts.one).toBe("A");
  });

  it("fails when a step's stream ends without a terminal result", async () => {
    const { foundry } = fakeFoundry({ "agent-a": [{ type: "text.delta", text: "partial" }] });
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" }],
    });
    await expect(runWorkflow(foundry, workflow, { prompt: "go" })).rejects.toMatchObject({
      code: "RUN_FAILED",
    });
  });

  it("continues past a skipped step to run later steps", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" },
        { id: "b", agent: "agent-b", produces: { name: "two" }, prompt: () => "b", when: () => false },
        { id: "c", agent: "agent-c", produces: { name: "three" }, prompt: () => "c" },
      ],
    });
    const { foundry } = fakeFoundry({
      "agent-a": completed("A"),
      "agent-b": completed("B"),
      "agent-c": completed("C"),
    });

    const types: string[] = [];
    const result = await (async () => {
      let last;
      for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
        types.push(event.type);
        last = event;
      }
      return last?.type === "workflow.completed" ? last.result : undefined;
    })();

    expect(types).toContain("step.skipped");
    expect(result?.artifacts).toEqual({ one: "A", three: "C" });
    expect(types.filter((t) => t === "step.started")).toHaveLength(2);
  });

  it("passes the artifacts produced so far to the when predicate", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" },
        {
          id: "b",
          agent: "agent-b",
          produces: { name: "two" },
          prompt: () => "b",
          when: ({ artifacts }) => artifacts.one === "A",
        },
      ],
    });
    const { foundry } = fakeFoundry({ "agent-a": completed("A"), "agent-b": completed("B") });

    const result = await runWorkflow(foundry, workflow, { prompt: "go" });
    expect(result.artifacts).toEqual({ one: "A", two: "B" });
  });
});

describe("streamWorkflow failures and abort", () => {
  it("fails fast with UNKNOWN_AGENT when a step references a missing agent", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "missing", produces: { name: "one" }, prompt: () => "a" }],
    });
    const { foundry } = fakeFoundry({});
    await expect(runWorkflow(foundry, workflow, { prompt: "go" })).rejects.toMatchObject({ code: "UNKNOWN_AGENT" });
  });

  it("propagates an agent run failure as a WorkflowError with the step id", async () => {
    const failure = {
      type: "run.failed",
      error: new FoundryError({ code: "RUN_FAILED", message: "agent blew up" }),
    } as const;
    const { foundry } = fakeFoundry({ "agent-a": [failure as never] });
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" }],
    });

    const events = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) events.push(event);

    const failed = events.find((e) => e.type === "step.failed");
    expect(failed?.type === "step.failed" && failed.error.code).toBe("RUN_FAILED");
    expect(failed?.type === "step.failed" && failed.error.stepID).toBe("a");
    expect(failed?.type === "step.failed" && failed.error.message).toBe("agent blew up");
  });

  it("propagates the failure kind and retryable flag to the WorkflowError", async () => {
    const failure = {
      type: "run.failed",
      error: new FoundryError({ code: "RUN_FAILED", message: "transient", kind: "retryable" }),
    } as const;
    const { foundry } = fakeFoundry({ "agent-a": [failure as never] });
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" }],
    });

    await expect(runWorkflow(foundry, workflow, { prompt: "go" })).rejects.toMatchObject({
      kind: "retryable",
      retryable: true,
    });
  });

  it("fails with ARTIFACT_VALIDATION_FAILED when structured output is invalid", async () => {
    const { foundry } = fakeFoundry({ "agent-a": completed("not json") });
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "a", agent: "agent-a", produces: { name: "plan", schema: z.object({ title: z.string() }) }, prompt: () => "a" },
      ],
    });
    await expect(runWorkflow(foundry, workflow, { prompt: "go" })).rejects.toMatchObject({
      code: "ARTIFACT_VALIDATION_FAILED",
    });
  });

  it("reports aborted status when the run is aborted", async () => {
    const aborted = [
      { type: "text.delta", text: "partial" },
      { type: "run.completed", result: { runID: "r", sessionID: "ses", output: "partial", status: "aborted" } },
    ] as never;
    const { foundry } = fakeFoundry({ "agent-a": aborted });
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" }],
    });
    const result = await runWorkflow(foundry, workflow, { prompt: "go" });
    expect(result.status).toBe("aborted");
  });
});

function scriptedFoundry(outputs: Record<string, (call: number) => string>): Foundry {
  const calls: Record<string, number> = {};
  return {
    mode: "embedded",
    agents: new Map(Object.keys(outputs).map((id) => [id, defineAgent({ id, description: "d", system: "s" })])),
    run: async () => {
      throw new Error("unused");
    },
    stream: (agent) => {
      const id = String(agent);
      calls[id] = (calls[id] ?? 0) + 1;
      const output = outputs[id](calls[id]);
      return (async function* () {
        yield {
          type: "run.completed",
          result: { runID: "r", sessionID: "s", output, status: "completed" },
        } as FoundryEvent;
      })();
    },
    close: async () => {},
  };
}

describe("streamWorkflow loops", () => {
  it("runs the body until the predicate is true", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "loop",
          type: "loop",
          maxIterations: 5,
          until: ({ artifacts }) => artifacts.count === "3",
          steps: [
            { id: "inc", agent: "counter", produces: { name: "count" }, prompt: () => "x" },
          ],
        },
      ],
    });
    const foundry = scriptedFoundry({ counter: (call) => String(call) });

    const types: string[] = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      types.push(event.type);
      if (event.type === "workflow.completed") result = event.result;
    }

    expect(types).toContain("loop.started");
    expect(types.filter((t) => t === "loop.iteration")).toHaveLength(3);
    expect(result?.loops?.loop).toEqual({ iterations: 3, converged: true });
  });

  it("stops at maxIterations and continues with converged false", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "loop",
          type: "loop",
          maxIterations: 2,
          until: () => false,
          steps: [
            { id: "inc", agent: "counter", produces: { name: "count" }, prompt: () => "x" },
          ],
        },
      ],
    });
    const foundry = scriptedFoundry({ counter: (call) => String(call) });

    const result = await runWorkflow(foundry, workflow, { prompt: "go" });
    expect(result.status).toBe("completed");
    expect(result.loops?.loop).toEqual({ iterations: 2, converged: false });
    expect(result.artifacts.count).toBe("2");
  });

  it("skips a conditional step inside a loop when its predicate is false", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "loop",
          type: "loop",
          maxIterations: 3,
          until: ({ artifacts }) => artifacts.review === "clean",
          steps: [
            { id: "review", agent: "reviewer", produces: { name: "review" }, prompt: () => "r" },
            {
              id: "fix",
              agent: "engineer",
              when: ({ artifacts }) => artifacts.review !== "clean",
              consumes: ["review"],
              produces: { name: "fixed" },
              prompt: () => "f",
            },
          ],
        },
      ],
    });
    const foundry = scriptedFoundry({ reviewer: () => "clean", engineer: () => "fixed" });

    const types: string[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) types.push(event.type);

    expect(types).toContain("step.skipped");
    expect(types.filter((t) => t === "loop.iteration")).toHaveLength(1);
  });

  it("fails the workflow when a step inside a loop fails", async () => {
    const failure = {
      type: "run.failed",
      error: new FoundryError({ code: "RUN_FAILED", message: "boom" }),
    } as const;
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "loop",
          type: "loop",
          maxIterations: 3,
          until: () => true,
          steps: [{ id: "s", agent: "agent-a", produces: { name: "one" }, prompt: () => "x" }],
        },
      ],
    });
    const { foundry } = fakeFoundry({ "agent-a": [failure as never] });

    const types: string[] = [];
    let last;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      types.push(event.type);
      last = event;
    }

    expect(types).toContain("step.failed");
    expect(last?.type).toBe("workflow.failed");
  });

  it("aborts the workflow when a step inside a loop is aborted", async () => {
    const aborted = [
      { type: "run.completed", result: { runID: "r", sessionID: "s", output: "", status: "aborted" } },
    ] as never;
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "loop",
          type: "loop",
          maxIterations: 3,
          until: () => true,
          steps: [{ id: "s", agent: "agent-a", produces: { name: "one" }, prompt: () => "x" }],
        },
      ],
    });
    const { foundry } = fakeFoundry({ "agent-a": aborted });

    const result = await runWorkflow(foundry, workflow, { prompt: "go" });
    expect(result.status).toBe("aborted");
  });
});

describe("streamWorkflow parallel", () => {
  it("runs branches concurrently and merges artifacts", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "seed", agent: "seeder", produces: { name: "code" }, prompt: () => "s" },
        { id: "panel", type: "parallel", steps: [
          { id: "a", agent: "ra", consumes: ["code"], produces: { name: "fa" }, prompt: () => "a" },
          { id: "b", agent: "rb", consumes: ["code"], produces: { name: "fb" }, prompt: () => "b" },
        ] },
      ],
    });
    const { foundry } = fakeFoundry({ seeder: completed("CODE"), ra: completed("A"), rb: completed("B") });

    const events: string[] = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event.type);
      if (event.type === "workflow.completed") result = event.result;
    }
    expect(result?.artifacts).toEqual({ code: "CODE", fa: "A", fb: "B" });
    expect(events).toContain("parallel.started");
    expect(events).toContain("parallel.completed");
  });

  it("tags branch step events with the parallelID", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "panel", type: "parallel", steps: [
          { id: "a", agent: "ra", produces: { name: "fa" }, prompt: () => "a" },
        ] },
      ],
    });
    const { foundry } = fakeFoundry({ ra: completed("A") });
    const started: unknown[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      if (event.type === "step.started") started.push(event.parallelID);
    }
    expect(started).toEqual(["panel"]);
  });

  it("runs every branch (wait-all) and fails the workflow if any fails", async () => {
    const failure = { type: "run.failed", error: new FoundryError({ code: "RUN_FAILED", message: "boom" }) } as const;
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "panel", type: "parallel", steps: [
          { id: "a", agent: "ra", produces: { name: "fa" }, prompt: () => "a" },
          { id: "b", agent: "rb", produces: { name: "fb" }, prompt: () => "b" },
        ] },
      ],
    });
    const { foundry } = fakeFoundry({ ra: completed("A"), rb: [failure as never] });

    const stepIDs: string[] = [];
    const types: string[] = [];
    let last;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      types.push(event.type);
      if (event.type === "step.completed") stepIDs.push(event.stepID);
      last = event;
    }
    expect(stepIDs).toContain("a");
    expect(types).toContain("step.failed");
    expect(types).toContain("parallel.completed");
    expect(last?.type).toBe("workflow.failed");
  });

  it("skips a conditional branch without producing an artifact", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "panel", type: "parallel", steps: [
          { id: "a", agent: "ra", produces: { name: "fa" }, prompt: () => "a" },
          { id: "b", agent: "rb", produces: { name: "fb" }, prompt: () => "b", when: () => false },
        ] },
      ],
    });
    const { foundry } = fakeFoundry({ ra: completed("A"), rb: completed("B") });
    const types: string[] = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      types.push(event.type);
      if (event.type === "workflow.completed") result = event.result;
    }
    expect(types).toContain("step.skipped");
    expect(result?.artifacts).toEqual({ fa: "A" });
  });

  it("starts all branches before any completes (concurrency)", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "panel", type: "parallel", steps: [
          { id: "a", agent: "ra", produces: { name: "fa" }, prompt: () => "a" },
          { id: "b", agent: "rb", produces: { name: "fb" }, prompt: () => "b" },
        ] },
      ],
    });
    const { foundry } = fakeFoundry({ ra: completed("A"), rb: completed("B") });

    const order: string[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      if (event.type === "step.started") order.push(`start:${event.stepID}`);
      if (event.type === "step.completed") order.push(`done:${event.stepID}`);
    }
    const lastStart = Math.max(order.indexOf("start:a"), order.indexOf("start:b"));
    const firstDone = Math.min(order.indexOf("done:a"), order.indexOf("done:b"));
    expect(lastStart).toBeGreaterThanOrEqual(0);
    expect(firstDone).toBeGreaterThan(lastStart);
  });

  it("aborts the workflow when a branch is aborted", async () => {
    const aborted = [
      { type: "run.completed", result: { runID: "r", sessionID: "s", output: "", status: "aborted" } },
    ] as never;
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "panel", type: "parallel", steps: [
          { id: "a", agent: "ra", produces: { name: "fa" }, prompt: () => "a" },
        ] },
      ],
    });
    const { foundry } = fakeFoundry({ ra: aborted });
    const result = await runWorkflow(foundry, workflow, { prompt: "go" });
    expect(result.status).toBe("aborted");
  });
});

describe("streamWorkflow capabilities", () => {
  it("passes run capabilities to every step", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" },
        { id: "b", agent: "agent-b", produces: { name: "two" }, prompt: () => "b" },
      ],
    });
    const { foundry, capabilities } = fakeFoundry({
      "agent-a": completed("A"),
      "agent-b": completed("B"),
    });
    const caps: CapabilitySet = { tools: ["read"], allowShell: false };

    await runWorkflow(foundry, workflow, { prompt: "go", capabilities: caps });

    expect(capabilities["agent-a"]).toEqual(caps);
    expect(capabilities["agent-b"]).toEqual(caps);
  });

  it("intersects workflow capabilities with a static step capability", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "a",
          agent: "agent-a",
          produces: { name: "one" },
          prompt: () => "a",
          capabilities: {
            tools: ["read", "write"],
            paths: ["/workspace/project/src"],
            allowShell: false,
          },
        },
      ],
    });
    const { foundry, capabilities } = fakeFoundry({ "agent-a": completed("A") });

    await runWorkflow(foundry, workflow, {
      prompt: "go",
      capabilities: {
        tools: ["read", "write", "shell"],
        paths: ["/workspace/project"],
        allowShell: true,
      },
    });

    expect(capabilities["agent-a"]).toEqual({
      tools: ["read", "write"],
      paths: ["/workspace/project/src"],
      allowShell: false,
    });
  });

  it("resolves a function capability from the workflow context", async () => {
    let observed: { prompt: string; artifact: unknown } | undefined;
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "seed", agent: "seeder", produces: { name: "code" }, prompt: () => "s" },
        {
          id: "review",
          agent: "reviewer",
          consumes: ["code"],
          produces: { name: "feedback" },
          prompt: () => "r",
          capabilities: (ctx) => {
            observed = { prompt: ctx.input.prompt, artifact: ctx.artifacts.code };
            return { tools: ["read"] };
          },
        },
      ],
    });
    const { foundry, capabilities } = fakeFoundry({
      seeder: completed("CODE"),
      reviewer: completed("FEEDBACK"),
    });

    await runWorkflow(foundry, workflow, { prompt: "go" });

    expect(observed).toEqual({ prompt: "go", artifact: "CODE" });
    expect(capabilities["reviewer"]).toEqual({ tools: ["read"] });
  });

  it("resolves step capabilities after when and skips the resolver for skipped steps", async () => {
    let resolved = 0;
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "a",
          agent: "agent-a",
          produces: { name: "one" },
          prompt: () => "a",
          when: () => false,
          capabilities: () => {
            resolved += 1;
            return { tools: ["read"] };
          },
        },
      ],
    });
    const { foundry, capabilities } = fakeFoundry({ "agent-a": completed("A") });

    const events: WorkflowEvent[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual([
      "workflow.started",
      "step.skipped",
      "workflow.completed",
    ]);
    expect(resolved).toBe(0);
    expect(capabilities["agent-a"]).toBeUndefined();
  });

  it("fails a sequential step with INVALID_DESCRIPTOR when the resolver throws", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "a",
          agent: "agent-a",
          produces: { name: "one" },
          prompt: () => "a",
          capabilities: () => {
            throw new Error("no caps today");
          },
        },
      ],
    });
    const { foundry, capabilities } = fakeFoundry({ "agent-a": completed("A") });

    const events: WorkflowEvent[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual([
      "workflow.started",
      "step.failed",
      "workflow.failed",
    ]);
    const failed = events.find((event) => event.type === "step.failed");
    expect(failed?.type === "step.failed" && failed.error.code).toBe("INVALID_DESCRIPTOR");
    expect(failed?.type === "step.failed" && failed.error.stepID).toBe("a");
    expect(failed?.type === "step.failed" && failed.error.message).toMatch(/no caps today/);
    expect(capabilities["agent-a"]).toBeUndefined();
  });

  it("fails a sequential step with INVALID_DESCRIPTOR when the resolver returns invalid capabilities", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "a",
          agent: "agent-a",
          produces: { name: "one" },
          prompt: () => "a",
          capabilities: () => ({ tools: ["nope"] }) as never,
        },
      ],
    });
    const { foundry, capabilities } = fakeFoundry({ "agent-a": completed("A") });

    await expect(runWorkflow(foundry, workflow, { prompt: "go" })).rejects.toMatchObject({
      code: "INVALID_DESCRIPTOR",
      stepID: "a",
    });
    expect(capabilities["agent-a"]).toBeUndefined();
  });

  it("preserves capability validation issue details on the step failure", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "a",
          agent: "agent-a",
          produces: { name: "one" },
          prompt: () => "a",
          capabilities: () => ({ tools: ["nope"] }) as never,
        },
      ],
    });
    const { foundry } = fakeFoundry({ "agent-a": completed("A") });

    const events: WorkflowEvent[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
    }

    const failure = events.find((event) => event.type === "step.failed");
    if (failure?.type !== "step.failed") throw new Error("expected step.failed");
    expect(failure.error.details).toMatchObject({
      issues: [expect.objectContaining({ path: ["tools", "0"] })],
    });
  });

  it("fails a sequential step with INVALID_DESCRIPTOR for invalid workflow capabilities", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" }],
    });
    const { foundry, capabilities } = fakeFoundry({ "agent-a": completed("A") });

    await expect(
      runWorkflow(foundry, workflow, {
        prompt: "go",
        capabilities: { tools: ["read"], extra: true } as never,
      }),
    ).rejects.toMatchObject({ code: "INVALID_DESCRIPTOR", stepID: "a" });
    expect(capabilities["agent-a"]).toBeUndefined();
  });

  it("fails a parallel branch with INVALID_DESCRIPTOR instead of RUN_FAILED", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "panel",
          type: "parallel",
          steps: [
            {
              id: "bad",
              agent: "ra",
              produces: { name: "fa" },
              prompt: () => "a",
              capabilities: () => ({ tools: ["unknown"] }) as never,
            },
            { id: "good", agent: "rb", produces: { name: "fb" }, prompt: () => "b" },
          ],
        },
      ],
    });
    const { foundry, prompts, capabilities } = fakeFoundry({
      ra: completed("A"),
      rb: completed("B"),
    });

    const events: WorkflowEvent[] = [];
    let last;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
      last = event;
    }

    const failure = events.find(
      (event) => event.type === "step.failed" && event.stepID === "bad",
    );
    expect(failure?.type === "step.failed" && failure.error.code).toBe("INVALID_DESCRIPTOR");
    expect(last?.type).toBe("workflow.failed");
    expect(last?.type === "workflow.failed" && last.error.code).toBe("INVALID_DESCRIPTOR");
    expect(prompts["ra"]).toBeUndefined();
    expect(prompts["rb"]).toBe("b");
    expect(capabilities["ra"]).toBeUndefined();
  });

  it("fails a parallel branch with INVALID_DESCRIPTOR when the resolver throws", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "panel",
          type: "parallel",
          steps: [
            {
              id: "bad",
              agent: "ra",
              produces: { name: "fa" },
              prompt: () => "a",
              capabilities: () => {
                throw new Error("boom");
              },
            },
          ],
        },
      ],
    });
    const { foundry } = fakeFoundry({ ra: completed("A") });

    const events: WorkflowEvent[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
    }

    const failure = events.find((event) => event.type === "step.failed");
    expect(failure?.type === "step.failed" && failure.error.code).toBe("INVALID_DESCRIPTOR");
    expect(failure?.type === "step.failed" && failure.error.message).toMatch(/boom/);
  });
});
