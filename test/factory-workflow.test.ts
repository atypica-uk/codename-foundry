import { describe, expect, it } from "vitest";
import { defineAgent } from "../src/descriptors/agent";
import { runWorkflow } from "../src/orchestration/run";
import { defineWorkflow } from "../src/orchestration/workflow";
import type { Foundry } from "../src/runtime/foundry";
import type { FoundryEvent } from "../src/runtime/events";
import { defineFactoryWorkflow } from "../examples/factory-workflow";
import { isCleanVerdict, reviewSchema } from "../examples/review";

function completed(output: string): FoundryEvent[] {
  return [
    { type: "text.delta", text: output },
    { type: "run.completed", result: { runID: "r", sessionID: "ses", output, status: "completed" } },
  ];
}

function scriptedFoundry(reviews: string[]) {
  let engineerCalls = 0;
  let reviewCalls = 0;
  const prompts: Record<string, string[]> = {};
  const agents = new Map(
    ["architect", "engineer", "reviewer"].map((id) => [id, defineAgent({ id, description: "d", system: "s" })]),
  );
  const foundry: Foundry = {
    mode: "embedded",
    agents,
    run: async () => {
      throw new Error("not used");
    },
    runCommand: async () => {
      throw new Error("not used");
    },
    stream: (agent, input) => {
      const id = String(agent);
      (prompts[id] ??= []).push(input.prompt);
      let events: FoundryEvent[];
      if (id === "architect") {
        events = completed("plan");
      } else if (id === "engineer") {
        engineerCalls += 1;
        events = completed(`code-${engineerCalls}`);
      } else {
        events = completed(reviews[Math.min(reviewCalls, reviews.length - 1)]);
        reviewCalls += 1;
      }
      return (async function* () {
        for (const event of events) yield event;
      })();
    },
    close: async () => {},
  };
  return { foundry, engineerCalls: () => engineerCalls, prompts };
}

describe("factory workflow review gate", () => {
  it("keeps iterating when the review asks for changes", async () => {
    const { foundry, engineerCalls } = scriptedFoundry([
      '{"verdict":"changes_requested","summary":"no","findings":["fix it"]}',
    ]);

    const result = await runWorkflow(
      foundry,
      defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict),
      { prompt: "go" },
    );

    expect(result.status).toBe("completed");
    expect(result.loops?.review).toEqual({ iterations: 3, converged: false });
    expect(engineerCalls()).toBe(4);
  });

  it("passes the structured verdict to the fix prompt", async () => {
    const { foundry, prompts } = scriptedFoundry([
      '{"verdict":"changes_requested","summary":"no","findings":["fix it"]}',
    ]);

    await runWorkflow(foundry, defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict), {
      prompt: "go",
    });

    const engineerPrompts = prompts.engineer ?? [];
    const lastPrompt = engineerPrompts[engineerPrompts.length - 1];
    expect(lastPrompt).toContain('"verdict": "changes_requested"');
    expect(lastPrompt).not.toContain("[object Object]");
  });

  it("stops after one review when the verdict is clean", async () => {
    const { foundry, engineerCalls } = scriptedFoundry(['```json\n{"verdict":"clean","summary":"ok"}\n```']);

    const result = await runWorkflow(
      foundry,
      defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict),
      { prompt: "go" },
    );

    expect(result.status).toBe("completed");
    expect(result.loops?.review).toEqual({ iterations: 1, converged: true });
    expect(engineerCalls()).toBe(1);
  });

  it("still converges when a clean summary mentions CHANGES_REQUESTED", async () => {
    const { foundry, engineerCalls } = scriptedFoundry([
      '{"verdict":"clean","summary":"Earlier feedback said CHANGES_REQUESTED, now fixed."}',
    ]);

    const result = await runWorkflow(
      foundry,
      defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict),
      { prompt: "go" },
    );

    expect(result.loops?.review).toEqual({ iterations: 1, converged: true });
    expect(engineerCalls()).toBe(1);
  });

  it("rejects a review that quotes a clean verdict inside prose", async () => {
    const { foundry } = scriptedFoundry([
      'The shape is:\n```json\n{"verdict":"clean","summary":"ok"}\n```\n\nThis needs changes.',
    ]);

    await expect(
      runWorkflow(foundry, defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict), {
        prompt: "go",
      }),
    ).rejects.toMatchObject({ code: "ARTIFACT_VALIDATION_FAILED" });
  });

  it("fails the run when the review is not a valid verdict", async () => {
    const { foundry } = scriptedFoundry(["not json"]);
    await expect(
      runWorkflow(foundry, defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict), { prompt: "go" }),
    ).rejects.toMatchObject({ code: "ARTIFACT_VALIDATION_FAILED" });
  });
});
