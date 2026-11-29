import { parseArtifact } from "./artifacts";
import { WorkflowError } from "./errors";
import type { WorkflowEvent, WorkflowInput, WorkflowResult } from "./events";
import type { WorkflowDescriptor } from "./workflow";
import type { Foundry } from "../runtime/foundry";
import type { RunResult } from "../runtime/events";
import { newID } from "../runtime/ids";

function resolveOutput(workflow: WorkflowDescriptor, artifacts: Record<string, unknown>): unknown {
  const last = workflow.steps[workflow.steps.length - 1];
  if (workflow.output === undefined) return artifacts[last.produces.name];
  if (Array.isArray(workflow.output)) {
    const out: Record<string, unknown> = {};
    for (const name of workflow.output) out[name] = artifacts[name];
    return out;
  }
  return artifacts[workflow.output];
}

export async function* streamWorkflow(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  input: WorkflowInput,
): AsyncIterable<WorkflowEvent> {
  const runID = newID("wf");
  const artifacts: Record<string, unknown> = {};

  yield { type: "workflow.started", workflowID: workflow.id, runID };

  for (const step of workflow.steps) {
    if (step.when && !step.when({ input, artifacts: { ...artifacts } })) {
      yield { type: "step.skipped", workflowID: workflow.id, stepID: step.id };
      continue;
    }

    if (!foundry.agents.has(step.agent)) {
      const error = new WorkflowError({
        code: "UNKNOWN_AGENT",
        message: `Workflow "${workflow.id}" step "${step.id}" references unknown agent "${step.agent}"`,
        stepID: step.id,
      });
      yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error };
      yield { type: "workflow.failed", workflowID: workflow.id, error };
      return;
    }

    yield { type: "step.started", workflowID: workflow.id, stepID: step.id, agentID: step.agent };

    const consumed: Record<string, unknown> = {};
    for (const name of step.consumes ?? []) consumed[name] = artifacts[name];
    const prompt = step.prompt({ input, artifacts: consumed });

    let result: RunResult | undefined;
    for await (const event of foundry.stream(step.agent, {
      prompt,
      directory: input.directory,
      files: input.files,
      signal: input.signal,
    })) {
      yield { type: "step.event", workflowID: workflow.id, stepID: step.id, event };
      if (event.type === "run.completed") result = event.result;
      if (event.type === "run.failed") {
        const error = new WorkflowError({
          code: event.error.code,
          message: event.error.message,
          details: event.error.details,
          cause: event.error,
          stepID: step.id,
        });
        yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error };
        yield { type: "workflow.failed", workflowID: workflow.id, error };
        return;
      }
    }

    if (!result) {
      const error = new WorkflowError({
        code: "RUN_FAILED",
        message: `Workflow "${workflow.id}" step "${step.id}" produced no result`,
        stepID: step.id,
      });
      yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error };
      yield { type: "workflow.failed", workflowID: workflow.id, error };
      return;
    }

    if (result.status === "aborted") {
      yield {
        type: "workflow.completed",
        workflowID: workflow.id,
        result: { workflowID: workflow.id, status: "aborted", artifacts: { ...artifacts }, output: undefined },
      };
      return;
    }

    if (result.status === "failed") {
      const error = new WorkflowError({
        code: "RUN_FAILED",
        message: `Workflow "${workflow.id}" step "${step.id}" failed`,
        stepID: step.id,
      });
      yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error };
      yield { type: "workflow.failed", workflowID: workflow.id, error };
      return;
    }

    const parsed = parseArtifact(step.produces, result.output);
    if (!parsed.ok) {
      const error = new WorkflowError({
        code: "ARTIFACT_VALIDATION_FAILED",
        message: parsed.message,
        stepID: step.id,
      });
      yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error };
      yield { type: "workflow.failed", workflowID: workflow.id, error };
      return;
    }

    artifacts[step.produces.name] = parsed.value;
    yield {
      type: "step.completed",
      workflowID: workflow.id,
      stepID: step.id,
      artifact: { name: step.produces.name, value: parsed.value },
    };
  }

  yield {
    type: "workflow.completed",
    workflowID: workflow.id,
    result: {
      workflowID: workflow.id,
      status: "completed",
      artifacts: { ...artifacts },
      output: resolveOutput(workflow, artifacts),
    },
  };
}

export async function runWorkflow(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  input: WorkflowInput,
): Promise<WorkflowResult> {
  let last: WorkflowEvent | undefined;
  for await (const event of streamWorkflow(foundry, workflow, input)) {
    last = event;
  }
  if (last?.type === "workflow.completed") return last.result;
  if (last?.type === "workflow.failed") throw last.error;
  throw new WorkflowError({ code: "RUN_FAILED", message: "Workflow produced no terminal event" });
}
