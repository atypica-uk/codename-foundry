import { describe, expect, it } from "vitest";
import { defineAgent } from "../src/descriptors/agent";
import { runWorkflow } from "../src/orchestration/run";
import { defineWorkflow } from "../src/orchestration/workflow";
import type { Foundry } from "../src/runtime/foundry";
import type { FoundryEvent } from "../src/runtime/events";
import { defineFactoryWorkflow } from "../examples/factory-workflow";
import { isCleanReview } from "../examples/review";

function completed(output: string): FoundryEvent[] {
  return [
    { type: "text.delta", text: output },
    { type: "run.completed", result: { runID: "r", sessionID: "ses", output, status: "completed" } },
  ];
}

function scriptedFoundry(reviews: string[]) {
  let engineerCalls = 0;
  let reviewCalls = 0;
  const agents = new Map(
    ["architect", "engineer", "reviewer"].map((id) => [id, defineAgent({ id, description: "d", system: "s" })]),
  );
  const foundry: Foundry = {
    agents,
    run: async () => {
      throw new Error("not used");
    },
    stream: (agent) => {
      const id = String(agent);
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
  return { foundry, engineerCalls: () => engineerCalls };
}

describe("factory workflow review gate", () => {
  it("keeps iterating when the echoed prompt mentions the clean marker", async () => {
    const { foundry, engineerCalls } = scriptedFoundry([
      "End with STATUS: CLEAN or STATUS: CHANGES_REQUESTED.\nSTATUS: CHANGES_REQUESTED",
    ]);

    const result = await runWorkflow(foundry, defineFactoryWorkflow(defineWorkflow, isCleanReview), { prompt: "go" });

    expect(result.status).toBe("completed");
    expect(result.loops?.review).toEqual({ iterations: 3, converged: false });
    expect(engineerCalls()).toBe(4);
  });

  it("stops after one review when the final line is clean", async () => {
    const { foundry, engineerCalls } = scriptedFoundry(["Looks good.\nSTATUS: CLEAN"]);

    const result = await runWorkflow(foundry, defineFactoryWorkflow(defineWorkflow, isCleanReview), { prompt: "go" });

    expect(result.status).toBe("completed");
    expect(result.loops?.review).toEqual({ iterations: 1, converged: true });
    expect(engineerCalls()).toBe(1);
  });

  it("does not run fix for a clean final line whose body mentions CHANGES_REQUESTED", async () => {
    const { foundry, engineerCalls } = scriptedFoundry([
      "Earlier feedback: STATUS: CHANGES_REQUESTED would block.\nSTATUS: CLEAN",
    ]);

    const result = await runWorkflow(foundry, defineFactoryWorkflow(defineWorkflow, isCleanReview), { prompt: "go" });

    expect(result.loops?.review).toEqual({ iterations: 1, converged: true });
    expect(engineerCalls()).toBe(1);
  });
});
