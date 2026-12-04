import { describe, expect, it } from "vitest";
import type { WorkflowEvent, WorkflowResult } from "../../src/orchestration/events";
import { WorkflowError } from "../../src/orchestration/errors";
import type { CommandResult } from "../../src/runtime/command";

const stepError = new WorkflowError({ code: "RUN_FAILED", message: "x", stepID: "s1" });

const commandResult: CommandResult = {
  command: "check",
  args: ["--fast"],
  cwd: ".",
  exitCode: 0,
  signal: null,
  timedOut: false,
  stdout: "ok",
  stderr: "",
  truncated: { stdout: false, stderr: false },
  durationMs: 5,
};

describe("WorkflowEvent", () => {
  it("covers the orchestration lifecycle with discriminated variants", () => {
    const events: WorkflowEvent[] = [
      { type: "workflow.started", workflowID: "w", runID: "run_1" },
      { type: "step.started", workflowID: "w", stepID: "s1", agentID: "a" },
      { type: "step.event", workflowID: "w", stepID: "s1", event: { type: "text.delta", text: "hi" } },
      { type: "step.completed", workflowID: "w", stepID: "s1", artifact: { name: "art", value: 1 } },
      { type: "artifact.captured", workflowID: "w", stepID: "s1", artifact: { name: "s1.repo", value: {} } },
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
      "artifact.captured",
      "step.failed",
      "workflow.completed",
      "workflow.failed",
    ]);
  });

  it("covers the loop lifecycle", () => {
    const events: WorkflowEvent[] = [
      { type: "loop.started", workflowID: "w", loopID: "l" },
      { type: "loop.iteration", workflowID: "w", loopID: "l", iteration: 0 },
      { type: "step.skipped", workflowID: "w", stepID: "s", loopID: "l", iteration: 0 },
      { type: "loop.completed", workflowID: "w", loopID: "l", iterations: 1, converged: true },
    ];
    expect(events.map((e) => e.type)).toEqual(["loop.started", "loop.iteration", "step.skipped", "loop.completed"]);
  });

  it("carries an optional usage aggregate on a workflow result", () => {
    const result: WorkflowResult = {
      workflowID: "w",
      status: "completed",
      artifacts: {},
      output: undefined,
      usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5, cost: 0, reported: true },
    };
    expect(result.usage?.totalTokens).toBe(5);
  });

  it("covers the parallel lifecycle", () => {
    const events: WorkflowEvent[] = [
      { type: "parallel.started", workflowID: "w", parallelID: "panel" },
      { type: "step.started", workflowID: "w", stepID: "a", agentID: "ra", parallelID: "panel" },
      { type: "parallel.completed", workflowID: "w", parallelID: "panel", branches: 2, failed: 0 },
    ];
    expect(events.map((event) => event.type)).toEqual(["parallel.started", "step.started", "parallel.completed"]);
  });

  it("covers the command lifecycle with loop tags", () => {
    const events: WorkflowEvent[] = [
      { type: "command.started", workflowID: "w", commandID: "check", loopID: "loop", iteration: 0 },
      {
        type: "command.completed",
        workflowID: "w",
        commandID: "check",
        artifact: { name: "check", value: commandResult },
        failed: false,
        loopID: "loop",
        iteration: 0,
      },
      {
        type: "command.failed",
        workflowID: "w",
        commandID: "check",
        error: stepError,
        loopID: "loop",
        iteration: 1,
      },
      { type: "command.skipped", workflowID: "w", commandID: "check", loopID: "loop", iteration: 2 },
    ];
    expect(events.map((event) => event.type)).toEqual([
      "command.started",
      "command.completed",
      "command.failed",
      "command.skipped",
    ]);
  });

  it("covers the verify lifecycle with loop tags", () => {
    const aggregate = { mode: "verify" as const, results: [], confirmed: [], refuted: [] };
    const events: WorkflowEvent[] = [
      {
        type: "verify.started",
        workflowID: "w",
        verifyID: "check",
        findings: 2,
        mode: "verify",
        loopID: "loop",
        iteration: 0,
      },
      {
        type: "verify.finding.completed",
        workflowID: "w",
        verifyID: "check",
        index: 1,
        verdict: "refuted",
        model: { providerID: "p", modelID: "m" },
        usage: { inputTokens: 1, outputTokens: 2, cost: 0, reported: true },
        loopID: "loop",
        iteration: 0,
      },
      {
        type: "verify.completed",
        workflowID: "w",
        verifyID: "check",
        artifact: { name: "verified", value: aggregate },
        loopID: "loop",
        iteration: 0,
      },
      {
        type: "verify.failed",
        workflowID: "w",
        verifyID: "check",
        error: stepError,
        loopID: "loop",
        iteration: 1,
      },
      { type: "verify.skipped", workflowID: "w", verifyID: "check", loopID: "loop", iteration: 2 },
    ];
    expect(events.map((event) => event.type)).toEqual([
      "verify.started",
      "verify.finding.completed",
      "verify.completed",
      "verify.failed",
      "verify.skipped",
    ]);
  });
});
