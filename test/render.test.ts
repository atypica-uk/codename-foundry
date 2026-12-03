import { describe, expect, it } from "vitest";
import { createRenderer, describeEvent } from "../examples/render";
import type { WorkflowEvent } from "../src/orchestration/events";
import { WorkflowError } from "../src/orchestration/errors";

const wf = (event: WorkflowEvent, verbose = false) => describeEvent(event, verbose);

describe("describeEvent", () => {
  it("renders workflow start", () => {
    expect(wf({ type: "workflow.started", workflowID: "factory", runID: "r" })).toBe("▶ factory");
  });

  it("renders step start without loop context", () => {
    expect(wf({ type: "step.started", workflowID: "w", stepID: "architect", agentID: "architect" })).toBe(
      "→ architect (architect)",
    );
  });

  it("renders step start with 1-based loop context", () => {
    expect(
      wf({ type: "step.started", workflowID: "w", stepID: "review-code", agentID: "reviewer", loopID: "review", iteration: 1 }),
    ).toBe("→ review-code (reviewer) [review #2]");
  });

  it("renders step completed with artifact name", () => {
    expect(
      wf({ type: "step.completed", workflowID: "w", stepID: "architect", artifact: { name: "plan", value: "x" } }),
    ).toBe("✓ architect → plan");
  });

  it("renders step skipped", () => {
    expect(wf({ type: "step.skipped", workflowID: "w", stepID: "fix" })).toBe("· fix (skipped)");
  });

  it("renders a captured repository artifact", () => {
    expect(
      wf({
        type: "artifact.captured",
        workflowID: "w",
        stepID: "build",
        artifact: { name: "build.repo", value: {} },
      }),
    ).toBe("✓ build captured");
  });

  it("renders the loop lifecycle", () => {
    expect(wf({ type: "loop.started", workflowID: "w", loopID: "review" })).toBe("↻ review");
    expect(wf({ type: "loop.iteration", workflowID: "w", loopID: "review", iteration: 0 })).toBe("  · iteration 1");
    expect(
      wf({ type: "loop.completed", workflowID: "w", loopID: "review", iterations: 2, converged: true }),
    ).toBe("✓ review — 2 iteration(s), converged");
    expect(
      wf({ type: "loop.completed", workflowID: "w", loopID: "review", iterations: 3, converged: false }),
    ).toBe("✓ review — 3 iteration(s), not converged");
  });

  it("renders step failure", () => {
    const event = {
      type: "step.failed",
      workflowID: "w",
      stepID: "s",
      error: new WorkflowError({ code: "RUN_FAILED", message: "boom" }),
    } as WorkflowEvent;
    expect(wf(event)).toBe("✗ s failed: boom");
  });

  it("renders workflow completed with artifact names", () => {
    expect(
      wf({
        type: "workflow.completed",
        workflowID: "w",
        result: { workflowID: "w", status: "completed", artifacts: { code: "x", review: "y" }, output: undefined },
      }),
    ).toBe("✔ completed — artifacts: code, review");
  });

  it("renders workflow failure", () => {
    const event = {
      type: "workflow.failed",
      workflowID: "w",
      error: new WorkflowError({ code: "RUN_FAILED", message: "boom" }),
    } as WorkflowEvent;
    expect(wf(event)).toBe("✗ workflow failed: boom");
  });

  it("returns undefined for text deltas", () => {
    expect(
      wf({ type: "step.event", workflowID: "w", stepID: "s", event: { type: "text.delta", text: "hi" } }),
    ).toBeUndefined();
  });

  it("renders tool lines only in verbose mode", () => {
    const event = {
      type: "step.event",
      workflowID: "w",
      stepID: "s",
      event: { type: "tool.started", tool: "read", input: {} },
    } as WorkflowEvent;
    expect(wf(event, false)).toBeUndefined();
    expect(wf(event, true)).toBe("⚙ read");
  });
});

describe("createRenderer", () => {
  it("streams text deltas inline in verbose mode and newlines before the next line", () => {
    const chunks: string[] = [];
    const render = createRenderer({ verbose: true, write: (chunk) => chunks.push(chunk) });
    render({ type: "step.event", workflowID: "w", stepID: "s", event: { type: "text.delta", text: "hello" } });
    render({ type: "step.event", workflowID: "w", stepID: "s", event: { type: "text.delta", text: " world" } });
    render({ type: "step.completed", workflowID: "w", stepID: "s", artifact: { name: "x", value: 1 } });
    expect(chunks.join("")).toBe("hello world\n✓ s → x\n");
  });

  it("does not write text deltas in non-verbose mode", () => {
    const chunks: string[] = [];
    const render = createRenderer({ verbose: false, write: (chunk) => chunks.push(chunk) });
    render({ type: "step.event", workflowID: "w", stepID: "s", event: { type: "text.delta", text: "hello" } });
    expect(chunks.join("")).toBe("");
  });

  it("renders tool completion and failure lines in verbose mode", () => {
    const chunks: string[] = [];
    const render = createRenderer({ verbose: true, write: (chunk) => chunks.push(chunk) });
    render({ type: "step.event", workflowID: "w", stepID: "s", event: { type: "tool.completed", tool: "read", result: { content: "ok" } } });
    render({ type: "step.event", workflowID: "w", stepID: "s", event: { type: "tool.failed", tool: "bash", error: new Error("boom") as never } });
    expect(chunks.join("")).toBe("⚙ read ✓\n⚙ bash ✗\n");
  });
});
