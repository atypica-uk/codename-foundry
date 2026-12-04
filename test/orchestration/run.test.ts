import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { streamWorkflow, runWorkflow } from "../../src/orchestration/run";
import { defineWorkflow } from "../../src/orchestration/workflow";
import { defineAgent } from "../../src/descriptors/agent";
import { FoundryError } from "../../src/runtime/errors";
import type { Foundry } from "../../src/runtime/foundry";
import type { FoundryEvent, RunInput, RunUsage } from "../../src/runtime/events";
import type { CapabilitySet } from "../../src/runtime/capabilities";
import type { RepoState } from "../../src/runtime/repoState";
import { usageToJson } from "../../src/runtime/usage";
import type { Json } from "../../src/types";
import type { WorkflowEvent } from "../../src/orchestration/events";

function completed(output: string): FoundryEvent[] {
  return [
    { type: "text.delta", text: output },
    { type: "run.completed", result: { runID: "r", sessionID: "ses", output, status: "completed" } },
  ];
}

function completedWithUsage(output: string, usage: RunUsage): FoundryEvent[] {
  return [
    { type: "text.delta", text: output },
    {
      type: "run.completed",
      result: { runID: "r", sessionID: "ses", output, status: "completed", usage },
    },
  ];
}

function abortedWithUsage(usage: RunUsage): FoundryEvent[] {
  return [
    {
      type: "text.delta",
      text: "partial",
    },
    {
      type: "run.completed",
      result: { runID: "r", sessionID: "ses", output: "partial", status: "aborted", usage },
    },
  ];
}

function failedWithUsage(usage: RunUsage, message = "boom", details?: Json): FoundryEvent[] {
  return [
    {
      type: "run.failed",
      error: new FoundryError({
        code: "RUN_FAILED",
        message,
        ...(details !== undefined ? { details } : {}),
      }),
      usage,
    },
  ];
}

function usageWith(
  inputTokens: number,
  outputTokens: number,
  extra: Partial<RunUsage> = {},
): RunUsage {
  const reasoningTokens = extra.reasoningTokens ?? 0;
  const cacheReadTokens = extra.cacheReadTokens ?? 0;
  const cacheWriteTokens = extra.cacheWriteTokens ?? 0;
  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens:
      inputTokens + outputTokens + reasoningTokens + cacheReadTokens + cacheWriteTokens,
    cost: 0,
    turns: 1,
    reported: true,
    ...extra,
  };
}

function fakeFoundry(
  scripts: Record<string, FoundryEvent[] | ((call: number) => FoundryEvent[])>,
  options: { mode?: Foundry["mode"] } = {},
) {
  const prompts: Record<string, string> = {};
  const capabilities: Record<string, CapabilitySet | undefined> = {};
  const captures: Record<string, Array<RunInput["capture"]>> = {};
  const budgets: Record<string, Array<RunInput["budget"]>> = {};
  const calls: Record<string, number> = {};
  const agents = new Map(
    Object.keys(scripts).map((id) => [id, defineAgent({ id, description: "d", system: "s" })]),
  );
  const foundry: Foundry = {
    mode: options.mode ?? "embedded",
    agents,
    run: async () => {
      throw new Error("not used");
    },
    runCommand: async () => {
      throw new Error("not used");
    },
    stream: (agent, input) => {
      const id = String(agent);
      calls[id] = (calls[id] ?? 0) + 1;
      prompts[id] = input.prompt;
      capabilities[id] = input.capabilities;
      (captures[id] ??= []).push(input.capture);
      (budgets[id] ??= []).push(input.budget);
      const script = scripts[id];
      const events = typeof script === "function" ? script(calls[id]!) : (script ?? []);
      return (async function* () {
        for (const event of events) yield event;
      })();
    },
    close: async () => {},
  };
  return { foundry, prompts, capabilities, captures, budgets };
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
    runCommand: async () => {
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

function repoState(tag: string): RepoState {
  return {
    head: `head-${tag}`,
    tree: `tree-${tag}`,
    dirty: true,
    status: ` M ${tag}.txt`,
    changedFiles: [`${tag}.txt`],
    diff: `diff-${tag}`,
  };
}

function completedWithRepo(output: string, repo: RepoState): FoundryEvent[] {
  return [
    { type: "text.delta", text: output },
    {
      type: "run.completed",
      result: { runID: "r", sessionID: "ses", output, status: "completed", repo },
    },
  ];
}

describe("streamWorkflow repo capture", () => {
  it("stores the repository artifact, exposes it downstream and emits artifact.captured", async () => {
    const repo = repoState("a");
    const workflow = defineWorkflow({
      id: "w",
      output: "a.repo",
      steps: [
        { id: "a", agent: "agent-a", capture: "all", produces: { name: "one" }, prompt: () => "a" },
        {
          id: "b",
          agent: "agent-b",
          consumes: ["a.repo"],
          produces: { name: "two" },
          prompt: ({ artifacts }) => `repo:${(artifacts["a.repo"] as RepoState).head}`,
        },
      ],
    });
    const { foundry, prompts, captures } = fakeFoundry(
      { "agent-a": completedWithRepo("A", repo), "agent-b": completed("B") },
      { mode: "isolated" },
    );

    const events: WorkflowEvent[] = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
      if (event.type === "workflow.completed") result = event.result;
    }

    expect(captures["agent-a"]).toEqual(["all"]);
    expect(captures["agent-b"]).toEqual([undefined]);
    expect(result?.artifacts.one).toBe("A");
    expect(result?.artifacts["a.repo"]).toEqual(repo);
    expect(result?.output).toEqual(repo);
    expect(prompts["agent-b"]).toBe("repo:head-a");

    const captured = events.find((event) => event.type === "artifact.captured");
    const capturedIndex = events.findIndex((event) => event.type === "artifact.captured");
    const completedIndex = events.findIndex(
      (event) => event.type === "step.completed" && event.stepID === "a",
    );
    expect(captured?.type === "artifact.captured" && captured.artifact).toEqual({
      name: "a.repo",
      value: repo,
    });
    expect(capturedIndex).toBeGreaterThan(-1);
    expect(capturedIndex).toBeLessThan(completedIndex);
  });

  it("passes a non-all capture selection to the stream unchanged", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "a",
          agent: "agent-a",
          capture: ["head", "diff"],
          produces: { name: "one" },
          prompt: () => "a",
        },
      ],
    });
    const { foundry, captures } = fakeFoundry(
      { "agent-a": completedWithRepo("A", repoState("a")) },
      { mode: "isolated" },
    );

    await runWorkflow(foundry, workflow, { prompt: "go" });

    expect(captures["agent-a"]).toEqual([["head", "diff"]]);
  });

  it("does not capture or pass capture when a step does not opt in", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" }],
    });
    const { foundry, captures } = fakeFoundry(
      { "agent-a": completedWithRepo("A", repoState("a")) },
      { mode: "isolated" },
    );

    const events: WorkflowEvent[] = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
      if (event.type === "workflow.completed") result = event.result;
    }

    expect(captures["agent-a"]).toEqual([undefined]);
    expect(events.some((event) => event.type === "artifact.captured")).toBe(false);
    expect(result?.artifacts).toEqual({ one: "A" });
  });

  it("stores the repository artifact without changing the step's own artifact or output", async () => {
    const repo = repoState("a");
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "agent-a", capture: "all", produces: { name: "one" }, prompt: () => "a" }],
    });
    const { foundry } = fakeFoundry(
      { "agent-a": completedWithRepo("A", repo) },
      { mode: "isolated" },
    );

    const events: WorkflowEvent[] = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
      if (event.type === "workflow.completed") result = event.result;
    }

    const completed = events.find((event) => event.type === "step.completed");
    expect(completed?.type === "step.completed" && completed.artifact).toEqual({
      name: "one",
      value: "A",
    });
    expect(result?.artifacts).toEqual({ "a.repo": repo, one: "A" });
    expect(result?.output).toBe("A");
  });

  for (const mode of ["embedded", "client"] as const) {
    it(`rejects capture in ${mode} mode before step.started`, async () => {
      const workflow = defineWorkflow({
        id: "w",
        steps: [{ id: "a", agent: "agent-a", capture: "all", produces: { name: "one" }, prompt: () => "a" }],
      });
      const { foundry, prompts } = fakeFoundry({ "agent-a": completed("A") }, { mode });

      const events: WorkflowEvent[] = [];
      for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
        events.push(event);
      }

      expect(events.map((event) => event.type)).toEqual([
        "workflow.started",
        "step.failed",
        "workflow.failed",
      ]);
      const failure = events.find((event) => event.type === "step.failed");
      expect(failure?.type === "step.failed" && failure.error.code).toBe("INVALID_DESCRIPTOR");
      expect(prompts["agent-a"]).toBeUndefined();
    });
  }

  it("rejects a skipped capturing step in embedded mode before step.started", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "a",
          agent: "agent-a",
          capture: "all",
          when: () => false,
          produces: { name: "one" },
          prompt: () => "a",
        },
      ],
    });
    const { foundry, prompts } = fakeFoundry({ "agent-a": completed("A") }, { mode: "embedded" });

    const events: WorkflowEvent[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual([
      "workflow.started",
      "step.failed",
      "workflow.failed",
    ]);
    const failure = events.find((event) => event.type === "step.failed");
    expect(failure?.type === "step.failed" && failure.error.code).toBe("INVALID_DESCRIPTOR");
    expect(prompts["agent-a"]).toBeUndefined();
  });

  it("maps a REPO_STATE_FAILED run failure to step.failed and workflow.failed without an artifact", async () => {
    const failure = {
      type: "run.failed",
      error: new FoundryError({ code: "REPO_STATE_FAILED", message: "capture failed" }),
    } as const;
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "agent-a", capture: "all", produces: { name: "one" }, prompt: () => "a" }],
    });
    const { foundry } = fakeFoundry({ "agent-a": [failure as never] }, { mode: "isolated" });

    const events: WorkflowEvent[] = [];
    let last;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
      last = event;
    }

    const failed = events.find((event) => event.type === "step.failed");
    expect(failed?.type === "step.failed" && failed.error.code).toBe("REPO_STATE_FAILED");
    expect(last?.type).toBe("workflow.failed");
    expect(last?.type === "workflow.failed" && last.error.code).toBe("REPO_STATE_FAILED");
    expect(events.some((event) => event.type === "artifact.captured")).toBe(false);
  });

  it("fails defensively with REPO_STATE_FAILED when a capture result has no repository state", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "agent-a", capture: "all", produces: { name: "one" }, prompt: () => "a" }],
    });
    const { foundry } = fakeFoundry({ "agent-a": completed("A") }, { mode: "isolated" });

    const events: WorkflowEvent[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
    }

    const failed = events.find((event) => event.type === "step.failed");
    expect(failed?.type === "step.failed" && failed.error.code).toBe("REPO_STATE_FAILED");
    expect(events.some((event) => event.type === "artifact.captured")).toBe(false);
  });

  it("tags loop captures with the loop position and keeps the last executed capture", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "loop",
          type: "loop",
          maxIterations: 3,
          until: ({ artifacts }) =>
            (artifacts["s.repo"] as RepoState | undefined)?.head === "head-3",
          steps: [
            {
              id: "s",
              agent: "agent-a",
              capture: "all",
              produces: { name: "one" },
              prompt: () => "s",
            },
          ],
        },
      ],
    });
    const { foundry } = fakeFoundry(
      {
        "agent-a": (call) => completedWithRepo(`out-${call}`, repoState(String(call))),
      },
      { mode: "isolated" },
    );

    const captured: Array<{ loopID?: string; iteration?: number; value: RepoState }> = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      if (event.type === "artifact.captured") {
        captured.push({
          loopID: event.loopID,
          iteration: event.iteration,
          value: event.artifact.value as RepoState,
        });
      }
      if (event.type === "workflow.completed") result = event.result;
    }

    expect(captured.map((entry) => [entry.loopID, entry.iteration])).toEqual([
      ["loop", 0],
      ["loop", 1],
      ["loop", 2],
    ]);
    expect(captured.map((entry) => entry.value.head)).toEqual(["head-1", "head-2", "head-3"]);
    expect(result?.artifacts["s.repo"]).toEqual(repoState("3"));
    expect(result?.artifacts.one).toBe("out-3");
  });

  it("leaves the previous repository artifact when a later iteration is skipped", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "loop",
          type: "loop",
          maxIterations: 2,
          until: () => false,
          steps: [
            {
              id: "s",
              agent: "agent-a",
              capture: "all",
              when: ({ artifacts }) => artifacts["s.repo"] === undefined,
              produces: { name: "one" },
              prompt: () => "s",
            },
          ],
        },
      ],
    });
    const { foundry } = fakeFoundry(
      {
        "agent-a": (call) => completedWithRepo(`out-${call}`, repoState(`call-${call}`)),
      },
      { mode: "isolated" },
    );

    const captured: RepoState[] = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      if (event.type === "artifact.captured") captured.push(event.artifact.value as RepoState);
      if (event.type === "workflow.completed") result = event.result;
    }

    expect(captured).toHaveLength(1);
    expect(result?.loops?.loop).toEqual({ iterations: 2, converged: false });
    expect(result?.artifacts["s.repo"]).toEqual(repoState("call-1"));
    expect(result?.artifacts.one).toBe("out-1");
  });

  it("re-validates a raw descriptor before streaming", async () => {
    const raw = {
      id: "w",
      steps: [
        {
          id: "panel",
          type: "parallel",
          steps: [
            { id: "a", agent: "agent-a", capture: "all", produces: { name: "fa" }, prompt: () => "a" },
          ],
        },
      ],
    } as never;
    const { foundry } = fakeFoundry({ "agent-a": completed("A") });

    await expect(
      (async () => {
        for await (const _event of streamWorkflow(foundry, raw, { prompt: "go" })) {
        }
      })(),
    ).rejects.toMatchObject({ code: "INVALID_DESCRIPTOR" });
  });
});

describe("streamWorkflow budgets and usage", () => {
  function step(id: string, agent: string, produces: string, budget?: RunInput["budget"]) {
    return { id, agent, produces: { name: produces }, prompt: () => id, ...(budget ? { budget } : {}) };
  }

  it("composes the step budget with the remaining workflow budget", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        step("a", "agent-a", "one", { maxTokens: 200 }),
        step("b", "agent-b", "two", { maxTokens: 40 }),
        step("c", "agent-c", "three"),
      ],
    });
    const { foundry, budgets } = fakeFoundry({
      "agent-a": completedWithUsage("A", usageWith(10, 0)),
      "agent-b": completedWithUsage("B", usageWith(10, 0)),
      "agent-c": completedWithUsage("C", usageWith(10, 0)),
    });

    await runWorkflow(foundry, workflow, { prompt: "go", budget: { maxTokens: 100 } });

    expect(budgets["agent-a"]).toEqual([{ maxTokens: 100 }]);
    expect(budgets["agent-b"]).toEqual([{ maxTokens: 40 }]);
    expect(budgets["agent-c"]).toEqual([{ maxTokens: 80 }]);
  });

  it("fails before step.started when the workflow budget is exhausted", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [step("a", "agent-a", "one"), step("b", "agent-b", "two")],
    });
    const { foundry, prompts } = fakeFoundry({
      "agent-a": completedWithUsage(
        "A",
        usageWith(10, 0, { model: { providerID: "p", modelID: "m" } }),
      ),
      "agent-b": completedWithUsage("B", usageWith(10, 0)),
    });

    const events: WorkflowEvent[] = [];
    for await (const event of streamWorkflow(foundry, workflow, {
      prompt: "go",
      budget: { maxTokens: 10 },
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.event",
      "step.event",
      "step.completed",
      "step.failed",
      "workflow.failed",
    ]);
    expect(events.some((event) => event.type === "step.started" && event.stepID === "b")).toBe(false);
    expect(prompts["agent-b"]).toBeUndefined();

    const stepFailure = events.find((event) => event.type === "step.failed");
    if (stepFailure?.type !== "step.failed") throw new Error("expected step.failed");
    expect(stepFailure.error.code).toBe("BUDGET_EXCEEDED");
    expect(stepFailure.error.kind).toBe("environment");
    expect(stepFailure.error.retryable).toBe(false);
    expect(stepFailure.error.stepID).toBe("b");
    expect(stepFailure.error.details).toMatchObject({ dimension: "maxTokens", limit: 10 });
    const stepDetails = stepFailure.error.details as { usage: { model?: unknown } };
    expect(stepDetails.usage.model).toBeUndefined();

    const workflowFailure = events.at(-1);
    if (workflowFailure?.type !== "workflow.failed") throw new Error("expected workflow.failed");
    expect(workflowFailure.error.code).toBe("BUDGET_EXCEEDED");
    expect(workflowFailure.error.details).toMatchObject({
      usage: expect.objectContaining({ totalTokens: 10, reported: true }),
    });
    const workflowDetails = workflowFailure.error.details as { usage: { model?: unknown } };
    expect(workflowDetails.usage.model).toBeUndefined();
  });

  it("keeps capability INVALID_DESCRIPTOR precedence over the budget preflight", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        step("a", "agent-a", "one"),
        {
          ...step("b", "agent-b", "two"),
          capabilities: () => ({ tools: ["nope"] }) as never,
        },
      ],
    });
    const { foundry, prompts } = fakeFoundry({
      "agent-a": completedWithUsage("A", usageWith(10, 0)),
      "agent-b": completedWithUsage("B", usageWith(10, 0)),
    });

    const events: WorkflowEvent[] = [];
    for await (const event of streamWorkflow(foundry, workflow, {
      prompt: "go",
      budget: { maxTokens: 10 },
    })) {
      events.push(event);
    }

    const failure = events.find((event) => event.type === "step.failed");
    expect(failure?.type === "step.failed" && failure.error.code).toBe("INVALID_DESCRIPTOR");
    expect(failure?.type === "step.failed" && failure.error.stepID).toBe("b");
    expect(prompts["agent-b"]).toBeUndefined();
  });

  it("keeps UNKNOWN_AGENT precedence over the budget preflight", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [step("a", "agent-a", "one"), step("b", "missing", "two")],
    });
    const { foundry, prompts } = fakeFoundry({
      "agent-a": completedWithUsage("A", usageWith(10, 0)),
    });

    const events: WorkflowEvent[] = [];
    for await (const event of streamWorkflow(foundry, workflow, {
      prompt: "go",
      budget: { maxTokens: 10 },
    })) {
      events.push(event);
    }

    expect(events.some((event) => event.type === "step.started" && event.stepID === "b")).toBe(false);
    const failure = events.find((event) => event.type === "step.failed");
    expect(failure?.type === "step.failed" && failure.error.code).toBe("UNKNOWN_AGENT");
    expect(failure?.type === "step.failed" && failure.error.stepID).toBe("b");
    expect(prompts["missing"]).toBeUndefined();
  });

  it("rejects an invalid workflow budget before workflow.started", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [step("a", "agent-a", "one")],
    });
    const { foundry } = fakeFoundry({ "agent-a": completed("A") });

    const events: WorkflowEvent[] = [];
    await expect(
      (async () => {
        for await (const event of streamWorkflow(foundry, workflow, {
          prompt: "go",
          budget: { maxTokens: 0 },
        })) {
          events.push(event);
        }
      })(),
    ).rejects.toMatchObject({ code: "INVALID_DESCRIPTOR" });
    expect(events).toEqual([]);
  });

  it("skips a when:false step despite an exhausted budget", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        step("a", "agent-a", "one"),
        { ...step("b", "agent-b", "two"), when: () => false },
      ],
    });
    const { foundry } = fakeFoundry({
      "agent-a": completedWithUsage("A", usageWith(10, 0)),
      "agent-b": completedWithUsage("B", usageWith(10, 0)),
    });

    const events: WorkflowEvent[] = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, {
      prompt: "go",
      budget: { maxTokens: 10 },
    })) {
      events.push(event);
      if (event.type === "workflow.completed") result = event.result;
    }

    expect(events.some((event) => event.type === "step.skipped")).toBe(true);
    expect(events.some((event) => event.type === "step.failed")).toBe(false);
    expect(result?.status).toBe("completed");
    expect(result?.usage).toMatchObject({ totalTokens: 10, reported: true });
  });

  it("aggregates usage across completed steps without double counting", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [step("a", "agent-a", "one"), step("b", "agent-b", "two")],
    });
    const first = usageWith(2, 3, {
      reasoningTokens: 1,
      cacheReadTokens: 1,
      cacheWriteTokens: 1,
      cost: 0.1,
      turns: 2,
      attempts: 1,
      model: { providerID: "p", modelID: "m1" },
      tools: { read: { started: 1, completed: 1, failed: 0 } },
    });
    const second = usageWith(4, 5, {
      cost: 0.2,
      turns: 1,
      attempts: 2,
      model: { providerID: "p", modelID: "m2" },
      tools: {
        read: { started: 1, completed: 0, failed: 1 },
        write: { started: 2, completed: 1, failed: 0 },
      },
    });
    const { foundry } = fakeFoundry({
      "agent-a": completedWithUsage("A", first),
      "agent-b": completedWithUsage("B", second),
    });

    const result = await runWorkflow(foundry, workflow, { prompt: "go" });

    expect(result.usage).toMatchObject({
      inputTokens: 6,
      outputTokens: 8,
      reasoningTokens: 1,
      cacheReadTokens: 1,
      cacheWriteTokens: 1,
      totalTokens: 17,
      cost: expect.closeTo(0.3, 10),
      turns: 3,
      attempts: 3,
      reported: true,
      tools: {
        read: { started: 2, completed: 1, failed: 1 },
        write: { started: 2, completed: 1, failed: 0 },
      },
    });
    expect(result.usage?.durationMs).toEqual(expect.any(Number));
    expect(result.usage?.model).toBeUndefined();
  });

  it("ORs reported across mixed true and false steps", async () => {
    for (const reports of [[true, false], [false, true]] as const) {
      const workflow = defineWorkflow({
        id: "w",
        steps: [step("a", "agent-a", "one"), step("b", "agent-b", "two")],
      });
      const { foundry } = fakeFoundry({
        "agent-a": completedWithUsage("A", usageWith(1, 0, { reported: reports[0] })),
        "agent-b": completedWithUsage("B", usageWith(1, 0, { reported: reports[1] })),
      });

      const result = await runWorkflow(foundry, workflow, { prompt: "go" });

      expect(result.usage?.reported).toBe(true);
    }
  });

  it("records all-skipped workflows as zero unreported usage", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ ...step("a", "agent-a", "one"), when: () => false }],
    });
    const { foundry } = fakeFoundry({ "agent-a": completed("A") });

    const result = await runWorkflow(foundry, workflow, { prompt: "go" });

    expect(result.usage).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cost: 0,
      turns: 0,
      reported: false,
    });
    expect(result.usage?.durationMs).toEqual(expect.any(Number));
    expect(result.usage?.model).toBeUndefined();
  });

  it("carries the aborted aggregate including the aborting step", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [step("a", "agent-a", "one"), step("b", "agent-b", "two")],
    });
    const { foundry } = fakeFoundry({
      "agent-a": completedWithUsage("A", usageWith(2, 1)),
      "agent-b": abortedWithUsage(usageWith(3, 2)),
    });

    const result = await runWorkflow(foundry, workflow, { prompt: "go" });

    expect(result.status).toBe("aborted");
    expect(result.usage).toMatchObject({ totalTokens: 8, reported: true });
    expect(result.usage?.durationMs).toEqual(expect.any(Number));
  });

  it("includes a reported parallel branch in the abort aggregate", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "panel",
          type: "parallel",
          steps: [step("a", "ra", "fa"), step("b", "rb", "fb")],
        },
      ],
    });
    const aborted = [
      { type: "run.completed", result: { runID: "r", sessionID: "s", output: "", status: "aborted" } },
    ] as never;
    const { foundry } = fakeFoundry({
      ra: completedWithUsage("A", usageWith(5, 0)),
      rb: aborted,
    });

    const result = await runWorkflow(foundry, workflow, { prompt: "go" });

    expect(result.status).toBe("aborted");
    expect(result.usage).toMatchObject({ totalTokens: 5, turns: 1, reported: true });
  });

  it("includes every step usage in the failed workflow error details", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [step("a", "agent-a", "one"), step("b", "agent-b", "two")],
    });
    const failure = usageWith(4, 1, { turns: 2 });
    const { foundry } = fakeFoundry({
      "agent-a": completedWithUsage("A", usageWith(2, 1)),
      "agent-b": failedWithUsage(failure),
    });

    const events: WorkflowEvent[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
    }

    const stepFailure = events.find((event) => event.type === "step.failed");
    if (stepFailure?.type !== "step.failed") throw new Error("expected step.failed");
    expect(stepFailure.error.details).toMatchObject({ usage: usageToJson(failure) });

    const workflowFailure = events.at(-1);
    if (workflowFailure?.type !== "workflow.failed") throw new Error("expected workflow.failed");
    expect(workflowFailure.error.code).toBe("RUN_FAILED");
    expect(workflowFailure.error.details).toMatchObject({
      usage: expect.objectContaining({ totalTokens: 8, turns: 3, reported: true }),
    });
  });

  it("preserves pre-existing run.failed details alongside usage", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [step("a", "agent-a", "one")],
    });
    const failureUsage = usageWith(3, 2);
    const existing = { reason: "provider_error", attempts: 2 };
    const { foundry } = fakeFoundry({
      "agent-a": failedWithUsage(failureUsage, "boom", existing),
    });

    const events: WorkflowEvent[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
    }

    const stepFailure = events.find((event) => event.type === "step.failed");
    if (stepFailure?.type !== "step.failed") throw new Error("expected step.failed");
    expect(stepFailure.error.details).toMatchObject({
      ...existing,
      usage: usageToJson(failureUsage),
    });

    const workflowFailure = events.at(-1);
    if (workflowFailure?.type !== "workflow.failed") throw new Error("expected workflow.failed");
    expect(workflowFailure.error.details).toMatchObject({
      ...existing,
      usage: expect.objectContaining({ totalTokens: 5, reported: true }),
    });
  });

  it("applies a step budget per loop invocation", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "loop",
          type: "loop",
          maxIterations: 3,
          until: () => false,
          steps: [step("s", "agent-a", "one", { maxTokens: 5 })],
        },
      ],
    });
    const { foundry, budgets } = fakeFoundry({
      "agent-a": completedWithUsage("x", usageWith(1, 0)),
    });

    const result = await runWorkflow(foundry, workflow, { prompt: "go" });

    expect(budgets["agent-a"]).toEqual([
      { maxTokens: 5 },
      { maxTokens: 5 },
      { maxTokens: 5 },
    ]);
    expect(result.usage).toMatchObject({ totalTokens: 3, turns: 3, reported: true });
  });

  it("recomputes the remaining workflow budget each loop iteration", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "loop",
          type: "loop",
          maxIterations: 3,
          until: () => false,
          steps: [step("s", "agent-a", "one")],
        },
      ],
    });
    const { foundry, budgets } = fakeFoundry({
      "agent-a": completedWithUsage("x", usageWith(1, 0)),
    });

    const events: WorkflowEvent[] = [];
    for await (const event of streamWorkflow(foundry, workflow, {
      prompt: "go",
      budget: { maxTokens: 2 },
    })) {
      events.push(event);
    }

    expect(budgets["agent-a"]).toEqual([{ maxTokens: 2 }, { maxTokens: 1 }]);
    expect(events.filter((event) => event.type === "step.started")).toHaveLength(2);
    const failure = events.find((event) => event.type === "step.failed");
    expect(failure?.type === "step.failed" && failure.error.code).toBe("BUDGET_EXCEEDED");
    expect(events.at(-1)?.type).toBe("workflow.failed");
  });

  it("passes the group-start remainder to every parallel branch and sums the results", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        step("seed", "seeder", "code"),
        {
          id: "panel",
          type: "parallel",
          steps: [step("a", "ra", "fa"), step("b", "rb", "fb")],
        },
      ],
    });
    const { foundry, budgets } = fakeFoundry({
      seeder: completedWithUsage("CODE", usageWith(10, 0)),
      ra: completedWithUsage("A", usageWith(5, 0)),
      rb: completedWithUsage("B", usageWith(5, 0)),
    });

    const result = await runWorkflow(foundry, workflow, {
      prompt: "go",
      budget: { maxTokens: 100 },
    });

    expect(budgets["ra"]).toEqual([{ maxTokens: 90 }]);
    expect(budgets["rb"]).toEqual([{ maxTokens: 90 }]);
    expect(result.usage).toMatchObject({ totalTokens: 20, turns: 3, reported: true });
  });

  it("sums both parallel branch usages into a failed workflow error", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "panel",
          type: "parallel",
          steps: [step("a", "ra", "fa"), step("b", "rb", "fb")],
        },
      ],
    });
    const { foundry } = fakeFoundry({
      ra: completedWithUsage("A", usageWith(5, 0)),
      rb: failedWithUsage(usageWith(4, 0)),
    });

    const events: WorkflowEvent[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event);
    }

    const failure = events.at(-1);
    if (failure?.type !== "workflow.failed") throw new Error("expected workflow.failed");
    expect(failure.error.details).toMatchObject({
      usage: expect.objectContaining({ totalTokens: 9, reported: true }),
    });
  });

  it("uses workflow wall-clock for duration and the remaining duration budget", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [step("a", "agent-a", "one"), step("b", "agent-b", "two")],
    });
    const { foundry, budgets } = fakeFoundry({
      "agent-a": completed("A"),
      "agent-b": completed("B"),
    });
    let now = 0;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => now);
    const originalStream = foundry.stream;
    foundry.stream = (agent, input) => {
      if (String(agent) === "agent-a") now = 2500;
      if (String(agent) === "agent-b") now = 3000;
      return originalStream(agent, input);
    };

    try {
      const result = await runWorkflow(foundry, workflow, {
        prompt: "go",
        budget: { maxDurationMs: 10000 },
      });

      expect(budgets["agent-a"]).toEqual([{ maxDurationMs: 10000 }]);
      expect(budgets["agent-b"]).toEqual([{ maxDurationMs: 7500 }]);
      expect(result.usage?.durationMs).toBe(3000);
    } finally {
      spy.mockRestore();
    }
  });
});
