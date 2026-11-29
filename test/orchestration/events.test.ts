import { describe, expect, it } from "vitest";
import type { WorkflowEvent } from "../../src/orchestration/events";
import { WorkflowError } from "../../src/orchestration/errors";

const stepError = new WorkflowError({ code: "RUN_FAILED", message: "x", stepID: "s1" });

describe("WorkflowEvent", () => {
  it("covers the orchestration lifecycle with discriminated variants", () => {
    const events: WorkflowEvent[] = [
      { type: "workflow.started", workflowID: "w", runID: "run_1" },
      { type: "step.started", workflowID: "w", stepID: "s1", agentID: "a" },
      { type: "step.event", workflowID: "w", stepID: "s1", event: { type: "text.delta", text: "hi" } },
      { type: "step.completed", workflowID: "w", stepID: "s1", artifact: { name: "art", value: 1 } },
      { type: "step.failed", workflowID: "w", stepID: "s1", error: stepError },
      {
        type: "workflow.completed",
        workflowID: "w",
        result: { workflowID: "w", status: "completed", artifacts: {}, output: undefined },
      },
      { type: "workflow.failed", workflowID: "w", error: stepError },
    ];
    expect(events.map((e) => e.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.event",
      "step.completed",
      "step.failed",
      "workflow.completed",
      "workflow.failed",
    ]);
  });
});
