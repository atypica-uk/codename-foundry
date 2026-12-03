import { parseArtifact } from "./artifacts";
import { WorkflowError } from "./errors";
import { isFoundryError, normalizeError } from "../runtime/errors";
import type { WorkflowEvent, WorkflowInput, WorkflowResult } from "./events";
import {
  defineWorkflow,
  type LoopDescriptor,
  type ParallelDescriptor,
  type StepDescriptor,
  type WorkflowContext,
  type WorkflowDescriptor,
  type WorkflowNode,
} from "./workflow";
import type { Foundry } from "../runtime/foundry";
import type { RunResult } from "../runtime/events";
import {
  intersectCapabilities,
  validateCapabilities,
  type CapabilitySet,
} from "../runtime/capabilities";
import { newID } from "../runtime/ids";

interface StepTag {
  loopID?: string;
  iteration?: number;
  parallelID?: string;
}

type StepResult =
  | { outcome: "completed" | "skipped" | "aborted"; error?: undefined }
  | { outcome: "failed"; error: WorkflowError };

interface EventQueue<T> {
  push(item: T): void;
  close(): void;
  drain(): AsyncGenerator<T>;
}

function createEventQueue<T>(): EventQueue<T> {
  const buffer: T[] = [];
  let notify: (() => void) | undefined;
  let closed = false;
  const wake = (): void => {
    if (notify) {
      const resolve = notify;
      notify = undefined;
      resolve();
    }
  };
  return {
    push(item) {
      buffer.push(item);
      wake();
    },
    close() {
      closed = true;
      wake();
    },
    async *drain() {
      for (;;) {
        while (buffer.length > 0) yield buffer.shift() as T;
        if (closed) return;
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      }
    },
  };
}

function isLoop(node: WorkflowNode): node is LoopDescriptor {
  return (node as LoopDescriptor).type === "loop";
}

function isParallel(node: WorkflowNode): node is ParallelDescriptor {
  return (node as ParallelDescriptor).type === "parallel";
}

function lastProducedName(workflow: WorkflowDescriptor): string {
  const last = workflow.steps[workflow.steps.length - 1];
  if (isLoop(last) || isParallel(last)) return last.steps[last.steps.length - 1].produces.name;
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

function resolveCapabilities(
  step: StepDescriptor,
  input: WorkflowInput,
  context: WorkflowContext,
): CapabilitySet | undefined {
  const workflow =
    input.capabilities === undefined ? undefined : validateCapabilities(input.capabilities);
  const stepCaps =
    step.capabilities === undefined
      ? undefined
      : validateCapabilities(
          typeof step.capabilities === "function" ? step.capabilities(context) : step.capabilities,
        );
  return intersectCapabilities(workflow, stepCaps);
}

function capabilityFailure(
  workflow: WorkflowDescriptor,
  step: StepDescriptor,
  error: unknown,
): WorkflowError {
  const detail = error instanceof Error ? error.message : String(error);
  const cause = isFoundryError(error) ? error : undefined;
  return new WorkflowError({
    code: "INVALID_DESCRIPTOR",
    message: `Workflow "${workflow.id}" step "${step.id}" has invalid capabilities: ${detail}`,
    details: cause?.details,
    kind: cause?.kind,
    retryable: cause?.retryable,
    cause: error,
    stepID: step.id,
  });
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
  tag: StepTag | undefined,
): AsyncGenerator<WorkflowEvent, StepResult> {
  const tagFields: StepTag = tag ?? {};
  const readContext = { ...artifacts };

  if (step.capture !== undefined && foundry.mode !== "isolated") {
    const error = new WorkflowError({
      code: "INVALID_DESCRIPTOR",
      message: `Workflow "${workflow.id}" step "${step.id}" cannot capture repository state in ${foundry.mode} mode`,
      stepID: step.id,
    });
    yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
    return { outcome: "failed", error };
  }

  if (step.when && !step.when({ input, artifacts: readContext })) {
    yield { type: "step.skipped", workflowID: workflow.id, stepID: step.id, ...tagFields };
    return { outcome: "skipped" };
  }

  let capabilities: CapabilitySet | undefined;
  try {
    capabilities = resolveCapabilities(step, input, { input, artifacts: readContext });
  } catch (error) {
    const failure = capabilityFailure(workflow, step, error);
    yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error: failure, ...tagFields };
    return { outcome: "failed", error: failure };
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
  for (const name of step.consumes ?? []) consumed[name] = readContext[name];
  const prompt = step.prompt({ input, artifacts: consumed });

  let result: RunResult | undefined;
  for await (const event of foundry.stream(step.agent, {
    prompt,
    directory: input.directory,
    files: input.files,
    signal: input.signal,
    capabilities,
    ...(step.capture !== undefined ? { capture: step.capture } : {}),
  })) {
    yield { type: "step.event", workflowID: workflow.id, stepID: step.id, event, ...tagFields };
    if (event.type === "run.completed") result = event.result;
    if (event.type === "run.failed") {
      const error = new WorkflowError({
        code: event.error.code,
        message: event.error.message,
        details: event.error.details,
        kind: event.error.kind,
        retryable: event.error.retryable,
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

  if (step.capture !== undefined) {
    if (!result.repo) {
      const error = new WorkflowError({
        code: "REPO_STATE_FAILED",
        message: `Workflow "${workflow.id}" step "${step.id}" did not return captured repository state`,
        stepID: step.id,
      });
      yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
      return { outcome: "failed", error };
    }
    const name = `${step.id}.repo`;
    artifacts[name] = result.repo;
    yield {
      type: "artifact.captured",
      workflowID: workflow.id,
      stepID: step.id,
      artifact: { name, value: result.repo },
      ...(tagFields.loopID !== undefined ? { loopID: tagFields.loopID } : {}),
      ...(tagFields.iteration !== undefined ? { iteration: tagFields.iteration } : {}),
    };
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

async function runBranch(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  step: StepDescriptor,
  input: WorkflowInput,
  artifacts: Record<string, unknown>,
  queue: EventQueue<WorkflowEvent>,
  parallelID: string,
): Promise<StepResult> {
  const generator = executeStep(foundry, workflow, step, input, artifacts, { parallelID });
  try {
    let next = await generator.next();
    while (!next.done) {
      queue.push(next.value);
      next = await generator.next();
    }
    return next.value;
  } catch (error) {
    const failure = normalizeError(error, "RUN_FAILED");
    queue.push({
      type: "step.failed",
      workflowID: workflow.id,
      stepID: step.id,
      error: failure,
      parallelID,
    });
    return { outcome: "failed", error: failure };
  }
}

/**
 * Streams a workflow's canonical events.
 *
 * Re-validates the descriptor at entry, so an invalid or raw descriptor throws
 * `FoundryError("INVALID_DESCRIPTOR")` instead of yielding `workflow.failed`.
 */
export async function* streamWorkflow(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  input: WorkflowInput,
): AsyncIterable<WorkflowEvent> {
  workflow = defineWorkflow(workflow);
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
        const tag: StepTag = { loopID: node.id, iteration: iterations };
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

    if (isParallel(node)) {
      yield { type: "parallel.started", workflowID: workflow.id, parallelID: node.id };
      const queue = createEventQueue<WorkflowEvent>();
      const branches = node.steps.map((step) =>
        runBranch(foundry, workflow, step, input, artifacts, queue, node.id),
      );
      void Promise.allSettled(branches).then(() => queue.close());

      for await (const event of queue.drain()) {
        yield event;
      }

      const settled = await Promise.allSettled(branches);
      const results: StepResult[] = settled.map((entry) =>
        entry.status === "fulfilled"
          ? entry.value
          : { outcome: "failed", error: normalizeError(entry.reason, "RUN_FAILED") },
      );

      if (input.signal?.aborted || results.some((result) => result.outcome === "aborted")) {
        yield { type: "workflow.completed", workflowID: workflow.id, result: abortedResult(workflow.id, artifacts, loops) };
        return;
      }

      const failures = results.filter(
        (result): result is { outcome: "failed"; error: WorkflowError } => result.outcome === "failed",
      );
      yield {
        type: "parallel.completed",
        workflowID: workflow.id,
        parallelID: node.id,
        branches: node.steps.length,
        failed: failures.length,
      };
      if (failures.length > 0) {
        yield { type: "workflow.failed", workflowID: workflow.id, error: failures[0].error };
        return;
      }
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

/** Runs a workflow and resolves the final `WorkflowResult` (throws `WorkflowError` on failure). */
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
