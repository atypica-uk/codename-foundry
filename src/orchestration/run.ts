import { parseArtifact } from "./artifacts";
import { WorkflowError } from "./errors";
import type { WorkflowEvent, WorkflowInput, WorkflowResult } from "./events";
import type {
  LoopDescriptor,
  StepDescriptor,
  WorkflowContext,
  WorkflowDescriptor,
  WorkflowNode,
} from "./workflow";
import type { Foundry } from "../runtime/foundry";
import type { RunResult } from "../runtime/events";
import { newID } from "../runtime/ids";

interface LoopTag {
  loopID: string;
  iteration: number;
}

type StepResult =
  | { outcome: "completed" | "skipped" | "aborted"; error?: undefined }
  | { outcome: "failed"; error: WorkflowError };

function isLoop(node: WorkflowNode): node is LoopDescriptor {
  return (node as LoopDescriptor).type === "loop";
}

function lastProducedName(workflow: WorkflowDescriptor): string {
  const last = workflow.steps[workflow.steps.length - 1];
  if (isLoop(last)) return last.steps[last.steps.length - 1].produces.name;
  return last.produces.name;
}

function resolveOutput(workflow: WorkflowDescriptor, artifacts: Record<string, unknown>): unknown {
  if (workflow.output === undefined) return artifacts[lastProducedName(workflow)];
  if (Array.isArray(workflow.output)) {
    const out: Record<string, unknown> = {};
    for (const name of workflow.output) out[name] = artifacts[name];
    return out;
  }
  return artifacts[workflow.output];
}

function abortedResult(
  workflowID: string,
  artifacts: Record<string, unknown>,
  loops: Record<string, { iterations: number; converged: boolean }>,
): WorkflowResult {
  return { workflowID, status: "aborted", artifacts: { ...artifacts }, output: undefined, loops };
}

async function* executeStep(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  step: StepDescriptor,
  input: WorkflowInput,
  artifacts: Record<string, unknown>,
  tag: LoopTag | undefined,
): AsyncGenerator<WorkflowEvent, StepResult> {
  const tagFields: { loopID?: string; iteration?: number } = tag
    ? { loopID: tag.loopID, iteration: tag.iteration }
    : {};

  if (step.when && !step.when({ input, artifacts: { ...artifacts } })) {
    yield { type: "step.skipped", workflowID: workflow.id, stepID: step.id, ...tagFields };
    return { outcome: "skipped" };
  }

  if (!foundry.agents.has(step.agent)) {
    const error = new WorkflowError({
      code: "UNKNOWN_AGENT",
      message: `Workflow "${workflow.id}" step "${step.id}" references unknown agent "${step.agent}"`,
      stepID: step.id,
    });
    yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
    return { outcome: "failed", error };
  }

  yield { type: "step.started", workflowID: workflow.id, stepID: step.id, agentID: step.agent, ...tagFields };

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
    yield { type: "step.event", workflowID: workflow.id, stepID: step.id, event, ...tagFields };
    if (event.type === "run.completed") result = event.result;
    if (event.type === "run.failed") {
      const error = new WorkflowError({
        code: event.error.code,
        message: event.error.message,
        details: event.error.details,
        cause: event.error,
        stepID: step.id,
      });
      yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
      return { outcome: "failed", error };
    }
  }

  if (!result) {
    const error = new WorkflowError({
      code: "RUN_FAILED",
      message: `Workflow "${workflow.id}" step "${step.id}" produced no result`,
      stepID: step.id,
    });
    yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
    return { outcome: "failed", error };
  }

  if (result.status === "aborted") return { outcome: "aborted" };

  if (result.status === "failed") {
    const error = new WorkflowError({
      code: "RUN_FAILED",
      message: `Workflow "${workflow.id}" step "${step.id}" failed`,
      stepID: step.id,
    });
    yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
    return { outcome: "failed", error };
  }

  const parsed = parseArtifact(step.produces, result.output);
  if (!parsed.ok) {
    const error = new WorkflowError({
      code: "ARTIFACT_VALIDATION_FAILED",
      message: parsed.message,
      stepID: step.id,
    });
    yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
    return { outcome: "failed", error };
  }

  artifacts[step.produces.name] = parsed.value;
  yield {
    type: "step.completed",
    workflowID: workflow.id,
    stepID: step.id,
    artifact: { name: step.produces.name, value: parsed.value },
    ...tagFields,
  };
  return { outcome: "completed" };
}

export async function* streamWorkflow(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  input: WorkflowInput,
): AsyncIterable<WorkflowEvent> {
  const runID = newID("wf");
  const artifacts: Record<string, unknown> = {};
  const loops: Record<string, { iterations: number; converged: boolean }> = {};

  yield { type: "workflow.started", workflowID: workflow.id, runID };

  for (const node of workflow.steps) {
    if (isLoop(node)) {
      yield { type: "loop.started", workflowID: workflow.id, loopID: node.id };
      let iterations = 0;
      let converged = false;

      for (;;) {
        const tag: LoopTag = { loopID: node.id, iteration: iterations };
        yield { type: "loop.iteration", workflowID: workflow.id, loopID: node.id, iteration: iterations };

        for (const step of node.steps) {
          const stepResult = yield* executeStep(foundry, workflow, step, input, artifacts, tag);
          if (stepResult.outcome === "failed") {
            yield { type: "workflow.failed", workflowID: workflow.id, error: stepResult.error };
            return;
          }
          if (stepResult.outcome === "aborted") {
            yield { type: "workflow.completed", workflowID: workflow.id, result: abortedResult(workflow.id, artifacts, loops) };
            return;
          }
        }

        iterations += 1;
        if (node.until({ input, artifacts: { ...artifacts } })) {
          converged = true;
          break;
        }
        if (iterations >= node.maxIterations) {
          converged = false;
          break;
        }
      }

      loops[node.id] = { iterations, converged };
      yield { type: "loop.completed", workflowID: workflow.id, loopID: node.id, iterations, converged };
      continue;
    }

    const stepResult = yield* executeStep(foundry, workflow, node, input, artifacts, undefined);
    if (stepResult.outcome === "failed") {
      yield { type: "workflow.failed", workflowID: workflow.id, error: stepResult.error };
      return;
    }
    if (stepResult.outcome === "aborted") {
      yield { type: "workflow.completed", workflowID: workflow.id, result: abortedResult(workflow.id, artifacts, loops) };
      return;
    }
  }

  yield {
    type: "workflow.completed",
    workflowID: workflow.id,
    result: {
      workflowID: workflow.id,
      status: "completed",
      artifacts: { ...artifacts },
      output: resolveOutput(workflow, artifacts),
      loops,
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
