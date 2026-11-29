import type { FoundryEvent } from "../runtime/events";
import type { WorkflowError } from "./errors";

export type { WorkflowInput } from "./workflow";

export interface WorkflowResult {
  workflowID: string;
  status: "completed" | "aborted";
  artifacts: Record<string, unknown>;
  output: unknown;
}

export type WorkflowEvent =
  | { type: "workflow.started"; workflowID: string; runID: string }
  | { type: "step.started"; workflowID: string; stepID: string; agentID: string }
  | { type: "step.event"; workflowID: string; stepID: string; event: FoundryEvent }
  | { type: "step.completed"; workflowID: string; stepID: string; artifact: { name: string; value: unknown } }
  | { type: "step.skipped"; workflowID: string; stepID: string }
  | { type: "step.failed"; workflowID: string; stepID: string; error: WorkflowError }
  | { type: "workflow.completed"; workflowID: string; result: WorkflowResult }
  | { type: "workflow.failed"; workflowID: string; error: WorkflowError };
