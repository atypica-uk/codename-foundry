import type { FoundryEvent, RunUsage } from "../runtime/events";
import type { CommandResult } from "../runtime/command";
import type { VerifyResult } from "./verify";
import type { WorkflowError } from "./errors";

export type { WorkflowInput } from "./workflow";

/** The result of a workflow run. */
export interface WorkflowResult {
  workflowID: string;
  status: "completed" | "aborted";
  artifacts: Record<string, unknown>;
  output: unknown;
  loops?: Record<string, { iterations: number; converged: boolean }>;
  /** Aggregate usage for the workflow; always populated, optional so existing literals keep compiling. */
  usage?: RunUsage;
}

/** The canonical stream of workflow events (steps, loops, parallel groups, terminal result). */
export type WorkflowEvent =
  | { type: "workflow.started"; workflowID: string; runID: string }
  | { type: "step.started"; workflowID: string; stepID: string; agentID: string; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "step.event"; workflowID: string; stepID: string; event: FoundryEvent; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "step.completed"; workflowID: string; stepID: string; artifact: { name: string; value: unknown }; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "artifact.captured"; workflowID: string; stepID: string; artifact: { name: string; value: unknown }; loopID?: string; iteration?: number }
  | { type: "step.skipped"; workflowID: string; stepID: string; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "step.failed"; workflowID: string; stepID: string; error: WorkflowError; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "command.started"; workflowID: string; commandID: string; loopID?: string; iteration?: number }
  | { type: "command.completed"; workflowID: string; commandID: string; artifact: { name: string; value: CommandResult }; failed: boolean; loopID?: string; iteration?: number }
  | { type: "command.failed"; workflowID: string; commandID: string; error: WorkflowError; loopID?: string; iteration?: number }
  | { type: "command.skipped"; workflowID: string; commandID: string; loopID?: string; iteration?: number }
  | { type: "verify.started"; workflowID: string; verifyID: string; findings: number; mode: "verify" | "refute"; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "verify.finding.completed"; workflowID: string; verifyID: string; index: number; verdict: "confirmed" | "refuted"; model?: RunUsage["model"]; usage?: RunUsage; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "verify.completed"; workflowID: string; verifyID: string; artifact: { name: string; value: VerifyResult }; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "verify.failed"; workflowID: string; verifyID: string; error: WorkflowError; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "verify.skipped"; workflowID: string; verifyID: string; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "loop.started"; workflowID: string; loopID: string }
  | { type: "loop.iteration"; workflowID: string; loopID: string; iteration: number }
  | { type: "loop.completed"; workflowID: string; loopID: string; iterations: number; converged: boolean }
  | { type: "parallel.started"; workflowID: string; parallelID: string }
  | { type: "parallel.completed"; workflowID: string; parallelID: string; branches: number; failed: number }
  | { type: "workflow.completed"; workflowID: string; result: WorkflowResult }
  | { type: "workflow.failed"; workflowID: string; error: WorkflowError };
