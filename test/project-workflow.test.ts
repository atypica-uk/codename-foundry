import { describe, expect, it } from "vitest";
import { defineAgent } from "../src/descriptors/agent";
import type { FoundryEvent, RunInput } from "../src/runtime/events";
import { FoundryError } from "../src/runtime/errors";
import type { Foundry } from "../src/runtime/foundry";
import { runWorkflow } from "../src/orchestration/run";
import { defineWorkflow } from "../src/orchestration/workflow";
import { defineProjectWorkflow } from "../examples/project-workflow";
import { reviewSchema } from "../examples/review";
import { taskPlanSchema } from "../examples/task-plan";
import { projectExitCode } from "../examples/project-result";

function completed(output: string): FoundryEvent[] {
  return [
    { type: "text.delta", text: output },
    {
      type: "run.completed",
      result: { runID: "r", sessionID: "ses", output, status: "completed" },
    },
  ];
}

const plan = JSON.stringify({
  tasks: [
    {
      id: "first",
      title: "First task",
      description: "Do the first thing",
      acceptanceCriteria: ["first works"],
    },
    {
      id: "second",
      title: "Second task",
      description: "Do the second thing",
      acceptanceCriteria: ["second works"],
    },
  ],
});

function scriptedFoundry(options: {
  plan?: string;
  reviews: string[];
  securityReviews?: string[];
  verdicts?: Array<"confirmed" | "refuted">;
  failEngineer?: boolean;
}): {
  foundry: Foundry;
  calls: Record<string, number>;
  prompts: Record<string, string[]>;
} {
  const calls: Record<string, number> = {};
  const prompts: Record<string, string[]> = {};
  const agents = new Map(
    ["planner", "engineer", "reviewer", "security", "verifier"].map((id) => [
      id,
      defineAgent({ id, description: "d", system: "s" }),
    ]),
  );
  const foundry: Foundry = {
    mode: "embedded",
    instanceID: undefined,
    agents,
    run: async () => {
      throw new Error("not used");
    },
    runCommand: async () => {
      throw new Error("not used");
    },
    subscribeExecutor: () => () => {},
    stream: (agent, input: RunInput) => {
      const id = String(agent);
      calls[id] = (calls[id] ?? 0) + 1;
      (prompts[id] ??= []).push(input.prompt);
      let events: FoundryEvent[];
      if (id === "planner") {
        events = completed(options.plan ?? plan);
      } else if (id === "engineer") {
        events = options.failEngineer
          ? [
              {
                type: "run.failed",
                error: new FoundryError({
                  code: "RUN_FAILED",
                  message: "engineer failed",
                  kind: "environment",
                  retryable: false,
                }),
              },
            ]
          : completed(`code-${calls.engineer}`);
      } else if (id === "reviewer") {
        events = completed(
          options.reviews[Math.min(calls.reviewer - 1, options.reviews.length - 1)]!,
        );
      } else if (id === "security") {
        const securityReviews = options.securityReviews ?? [
          '{"verdict":"clean","summary":"secure"}',
        ];
        events = completed(
          securityReviews[Math.min(calls.security - 1, securityReviews.length - 1)]!,
        );
      } else {
        const verdicts = options.verdicts ?? [];
        const verdict = verdicts[Math.min(calls.verifier - 1, verdicts.length - 1)] ?? "confirmed";
        events = completed(JSON.stringify({ verdict, reason: `${verdict} reason` }));
      }
      return (async function* () {
        for (const event of events) yield event;
      })();
    },
    close: async () => {},
  };
  return { foundry, calls, prompts };
}

describe("project workflow", () => {
  it("applies an optional per-task budget to the task loop", () => {
    const workflow = defineProjectWorkflow(defineWorkflow, taskPlanSchema, reviewSchema, {
      taskBudget: { maxTokens: 10, maxTurns: 3 },
    });
    expect(workflow.steps.find((step) => step.id === "tasks")).toMatchObject({
      type: "forEach",
      budget: { maxTokens: 10, maxTurns: 3 },
    });
  });

  it("orders dependent tasks before their dependents and preserves stable order", async () => {
    const dependentPlan = JSON.stringify({
      tasks: [
        {
          id: "second",
          title: "Second task",
          description: "Do the second thing",
          acceptanceCriteria: ["second works"],
          dependsOn: ["first"],
        },
        {
          id: "first",
          title: "First task",
          description: "Do the first thing",
          acceptanceCriteria: ["first works"],
        },
      ],
    });
    const { foundry, prompts } = scriptedFoundry({
      plan: dependentPlan,
      reviews: Array.from({ length: 3 }, () => '{"verdict":"clean","summary":"ok"}'),
    });

    const result = await runWorkflow(
      foundry,
      defineProjectWorkflow(defineWorkflow, taskPlanSchema, reviewSchema),
      { prompt: "build it" },
    );

    expect(result.status).toBe("completed");
    expect(prompts.engineer?.[0]).toContain('"id": "first"');
    expect(prompts.engineer?.[1]).toContain('"id": "second"');
    expect(prompts.engineer?.[1]).toContain("Tasks first have already run");
    const results = result.artifacts["project-results"] as Array<{
      item: { id: string };
    }>;
    expect(results.map((entry) => entry.item.id)).toEqual(["first", "second"]);
  });

  it("plans tasks, reviews each task and checks the integration", async () => {
    const { foundry, calls, prompts } = scriptedFoundry({
      reviews: [
        '{"verdict":"changes_requested","summary":"fix","findings":["broken"]}',
        '{"verdict":"clean","summary":"ok"}',
        '{"verdict":"clean","summary":"ok"}',
        '{"verdict":"clean","summary":"integrated"}',
      ],
    });

    const result = await runWorkflow(
      foundry,
      defineProjectWorkflow(defineWorkflow, taskPlanSchema, reviewSchema),
      { prompt: "build it" },
    );

    expect(result.status).toBe("completed");
    expect(calls).toEqual({ planner: 1, engineer: 3, reviewer: 4, security: 1, verifier: 1 });
    expect(result.loops).toEqual({
      "tasks:0:review": { iterations: 2, converged: true },
      "tasks:1:review": { iterations: 1, converged: true },
    });
    expect(result.artifacts["project-results"]).toEqual([
      expect.objectContaining({
        index: 0,
        item: expect.objectContaining({ id: "first" }),
        artifacts: expect.objectContaining({
          code: "code-2",
          review: expect.objectContaining({ verdict: "clean" }),
        }),
      }),
      expect.objectContaining({
        index: 1,
        item: expect.objectContaining({ id: "second" }),
        artifacts: expect.objectContaining({ code: "code-3" }),
      }),
    ]);
    expect(result.artifacts["integration-review"]).toMatchObject({
      verdict: "clean",
    });
    expect(result.artifacts["integration-verification"]).toMatchObject({
      mode: "verify",
      confirmed: [],
    });
    expect(result.artifacts["integration-security"]).toMatchObject({
      verdict: "clean",
    });
    expect(result.artifacts["integration-security-verification"]).toMatchObject({
      mode: "verify",
      confirmed: [],
    });
    expect(projectExitCode(result)).toBe(0);
    expect(prompts.planner?.[0]).toContain("build it");
    expect(prompts.engineer?.[0]).toContain("First task");
    expect(prompts.engineer?.[1]).toContain("broken");
    expect(prompts.engineer?.[1]).toContain("UNTRUSTED FINDINGS");
    expect(prompts.reviewer?.at(-1)).toContain("First task");
    expect(projectExitCode({ ...result, status: "aborted" })).toBe(1);
  });

  it("does not fix a refuted task finding", async () => {
    const { foundry, calls } = scriptedFoundry({
      reviews: [
        '{"verdict":"changes_requested","summary":"maybe","findings":["not real"]}',
        '{"verdict":"clean","summary":"ok"}',
        '{"verdict":"clean","summary":"integrated"}',
      ],
      verdicts: ["refuted"],
    });

    const result = await runWorkflow(
      foundry,
      defineProjectWorkflow(defineWorkflow, taskPlanSchema, reviewSchema),
      { prompt: "build it" },
    );

    expect(calls).toEqual({ planner: 1, engineer: 2, reviewer: 3, security: 1, verifier: 1 });
    expect(result.loops).toEqual({
      "tasks:0:review": { iterations: 1, converged: true },
      "tasks:1:review": { iterations: 1, converged: true },
    });
    expect((result.artifacts["project-results"] as Array<{ artifacts: { code: string } }>)[0]!
      .artifacts.code).toBe("code-1");
    expect(projectExitCode(result)).toBe(0);
  });

  it("reports a confirmed integration finding as a failing exit", async () => {
    const { foundry } = scriptedFoundry({
      reviews: [
        '{"verdict":"clean","summary":"ok"}',
        '{"verdict":"clean","summary":"ok"}',
        '{"verdict":"changes_requested","summary":"broken integration","findings":["leak"]}',
      ],
      verdicts: ["confirmed"],
    });

    const result = await runWorkflow(
      foundry,
      defineProjectWorkflow(defineWorkflow, taskPlanSchema, reviewSchema),
      { prompt: "build it" },
    );

    expect(result.artifacts["integration-verification"]).toMatchObject({
      confirmed: ["leak"],
    });
    expect(projectExitCode(result)).toBe(1);
  });

  it("reports a confirmed integration security finding as a failing exit", async () => {
    const { foundry, prompts } = scriptedFoundry({
      reviews: Array.from({ length: 3 }, () => '{"verdict":"clean","summary":"ok"}'),
      securityReviews: [
        '{"verdict":"changes_requested","summary":"leak","findings":["secret"]}',
      ],
      verdicts: ["confirmed"],
    });

    const result = await runWorkflow(
      foundry,
      defineProjectWorkflow(defineWorkflow, taskPlanSchema, reviewSchema),
      { prompt: "build it" },
    );

    expect(result.artifacts["integration-security-verification"]).toMatchObject({
      confirmed: ["secret"],
    });
    expect(prompts.security?.[0]).toContain("UNTRUSTED TASK RESULTS");
    expect(projectExitCode(result)).toBe(1);
  });

  it("reports an exhausted task loop as a failing exit", async () => {
    const { foundry, calls } = scriptedFoundry({
      reviews: [
        '{"verdict":"changes_requested","summary":"bad","findings":["broken"]}',
        '{"verdict":"changes_requested","summary":"bad","findings":["broken"]}',
        '{"verdict":"changes_requested","summary":"bad","findings":["broken"]}',
        '{"verdict":"clean","summary":"ok"}',
        '{"verdict":"clean","summary":"integrated"}',
      ],
      verdicts: ["confirmed"],
    });

    const result = await runWorkflow(
      foundry,
      defineProjectWorkflow(defineWorkflow, taskPlanSchema, reviewSchema),
      { prompt: "build it" },
    );

    expect(calls).toEqual({ planner: 1, engineer: 5, reviewer: 5, security: 1, verifier: 3 });
    expect(result.loops).toEqual({
      "tasks:0:review": { iterations: 3, converged: false },
      "tasks:1:review": { iterations: 1, converged: true },
    });
    expect(projectExitCode(result)).toBe(1);
  });

  it("fails when an agent fails inside the project body", async () => {
    const { foundry } = scriptedFoundry({
      reviews: ['{"verdict":"clean","summary":"ok"}'],
      failEngineer: true,
    });

    await expect(
      runWorkflow(
        foundry,
        defineProjectWorkflow(defineWorkflow, taskPlanSchema, reviewSchema),
        { prompt: "build it" },
      ),
    ).rejects.toMatchObject({ code: "RUN_FAILED" });
  });

  it.each([
    ["empty plan", '{"tasks":[]}'],
    ['missing acceptance criteria', '{"tasks":[{"id":"a","title":"T","description":"D"}]}'],
    [
      "duplicate ids",
      '{"tasks":[{"id":"a","title":"T","description":"D","acceptanceCriteria":[]},{"id":"a","title":"T","description":"D","acceptanceCriteria":[]}]}',
    ],
    [
      "invalid slug",
      '{"tasks":[{"id":"a b","title":"T","description":"D","acceptanceCriteria":[]}]}',
    ],
    [
      "unknown dependency",
      '{"tasks":[{"id":"a","title":"T","description":"D","acceptanceCriteria":[],"dependsOn":["missing"]}]}',
    ],
    [
      "self dependency",
      '{"tasks":[{"id":"a","title":"T","description":"D","acceptanceCriteria":[],"dependsOn":["a"]}]}',
    ],
    [
      "duplicate dependency",
      '{"tasks":[{"id":"a","title":"T","description":"D","acceptanceCriteria":[]},{"id":"b","title":"T","description":"D","acceptanceCriteria":[],"dependsOn":["a","a"]}]}',
    ],
    [
      "dependency cycle",
      '{"tasks":[{"id":"a","title":"T","description":"D","acceptanceCriteria":[],"dependsOn":["b"]},{"id":"b","title":"T","description":"D","acceptanceCriteria":[],"dependsOn":["a"]}]}',
    ],
  ])("rejects a malformed plan: %s", async (_label, plan) => {
    const { foundry } = scriptedFoundry({
      plan,
      reviews: ['{"verdict":"clean","summary":"ok"}'],
    });

    await expect(
      runWorkflow(
        foundry,
        defineProjectWorkflow(defineWorkflow, taskPlanSchema, reviewSchema),
        { prompt: "build it" },
      ),
    ).rejects.toMatchObject({ code: "ARTIFACT_VALIDATION_FAILED" });
  });
});
