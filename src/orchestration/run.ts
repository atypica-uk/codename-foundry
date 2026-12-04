import { parseArtifact } from "./artifacts";
import { WorkflowError } from "./errors";
import { isFoundryError, normalizeError } from "../runtime/errors";
import type { WorkflowEvent, WorkflowInput, WorkflowResult } from "./events";
import type { RunResult, RunUsage } from "../runtime/events";
import {
  defineWorkflow,
  type CommandDescriptor,
  type LoopDescriptor,
  type ParallelDescriptor,
  type StepDescriptor,
  type WorkflowContext,
  type WorkflowDescriptor,
  type WorkflowNode,
} from "./workflow";
import type { Foundry } from "../runtime/foundry";
import { commandResultToJson, type CommandResult } from "../runtime/command";
import {
  composeBudgets,
  exceededDimension,
  isBudgetExhausted,
  remainingBudget,
  validateBudget,
  type Budget,
} from "../runtime/budget";
import { addRunUsage, emptyRunUsage, usageToJson } from "../runtime/usage";
import type { Json } from "../types";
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

interface StepContext extends StepTag {
  used: RunUsage;
  workflowStart: number;
}

type StepResult =
  | { outcome: "completed" | "skipped" | "aborted"; error?: undefined; usage?: RunUsage }
  | { outcome: "failed"; error: WorkflowError; usage?: RunUsage };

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

function isCommand(node: WorkflowNode): node is CommandDescriptor {
  return (node as CommandDescriptor).type === "command";
}

function hasCommandNode(workflow: WorkflowDescriptor): boolean {
  for (const node of workflow.steps) {
    if (isCommand(node)) return true;
    if (isLoop(node) && node.steps.some((step) => isCommand(step))) return true;
  }
  return false;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function lastProducedName(workflow: WorkflowDescriptor): string {
  const last = workflow.steps[workflow.steps.length - 1];
  if (isCommand(last)) return last.produces.name;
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
  usage: RunUsage,
): WorkflowResult {
  return { workflowID, status: "aborted", artifacts: { ...artifacts }, output: undefined, loops, usage };
}

function mergeUsageDetails(details: Json | undefined, usage: RunUsage): Json {
  const usageJson = usageToJson(usage);
  if (details === undefined) return { usage: usageJson };
  if (typeof details !== "object" || details === null || Array.isArray(details)) {
    return { details, usage: usageJson };
  }
  return { ...details, usage: usageJson };
}

function budgetFailure(
  workflow: WorkflowDescriptor,
  step: StepDescriptor,
  budget: Budget,
  used: RunUsage,
): WorkflowError {
  const dimension = exceededDimension(budget, used);
  return new WorkflowError({
    code: "BUDGET_EXCEEDED",
    kind: "environment",
    retryable: false,
    message: `Workflow "${workflow.id}" step "${step.id}" exceeded the workflow budget`,
    details: {
      dimension: dimension ?? "unknown",
      limit: dimension === undefined ? 0 : (budget[dimension] ?? 0),
      usage: usageToJson(used),
    },
    stepID: step.id,
  });
}

function withWorkflowUsage(error: WorkflowError, usage: RunUsage): WorkflowError {
  return new WorkflowError({
    code: error.code,
    message: error.message,
    details: mergeUsageDetails(error.details, usage),
    kind: error.kind,
    retryable: error.retryable,
    cause: error,
    stepID: error.stepID,
  });
}

function aggregateUsage(usage: RunUsage, workflowStart: number): RunUsage {
  const result: RunUsage = {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.reasoningTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    totalTokens: usage.totalTokens,
    cost: usage.cost,
    turns: usage.turns,
    attempts: usage.attempts,
    reported: usage.reported,
    durationMs: Date.now() - workflowStart,
  };
  if (usage.tools !== undefined) result.tools = usage.tools;
  return result;
}

function addStepUsage(total: RunUsage, result: StepResult): RunUsage {
  return result.usage === undefined ? total : addRunUsage(total, result.usage);
}

async function* executeStep(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  step: StepDescriptor,
  input: WorkflowInput,
  artifacts: Record<string, unknown>,
  context: StepContext,
): AsyncGenerator<WorkflowEvent, StepResult> {
  const tagFields: StepTag = {};
  if (context.loopID !== undefined) tagFields.loopID = context.loopID;
  if (context.iteration !== undefined) tagFields.iteration = context.iteration;
  if (context.parallelID !== undefined) tagFields.parallelID = context.parallelID;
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

  const workflowUsed = aggregateUsage(context.used, context.workflowStart);
  const remaining = remainingBudget(input.budget, workflowUsed);
  if (
    input.budget !== undefined &&
    remaining !== undefined &&
    isBudgetExhausted(remaining, emptyRunUsage())
  ) {
    const error = budgetFailure(workflow, step, input.budget, workflowUsed);
    yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
    return { outcome: "failed", error };
  }
  const effectiveBudget = composeBudgets(step.budget, remaining);

  yield { type: "step.started", workflowID: workflow.id, stepID: step.id, agentID: step.agent, ...tagFields };

  const consumed: Record<string, unknown> = {};
  for (const name of step.consumes ?? []) consumed[name] = readContext[name];
  const prompt = step.prompt({ input, artifacts: consumed });

  let result: RunResult | undefined;
  let usage: RunUsage | undefined;
  for await (const event of foundry.stream(step.agent, {
    prompt,
    directory: input.directory,
    files: input.files,
    signal: input.signal,
    capabilities,
    ...(effectiveBudget !== undefined ? { budget: effectiveBudget } : {}),
    ...(step.capture !== undefined ? { capture: step.capture } : {}),
  })) {
    yield { type: "step.event", workflowID: workflow.id, stepID: step.id, event, ...tagFields };
    if (event.type === "run.completed") {
      result = event.result;
      usage = event.result.usage;
    }
    if (event.type === "run.failed") {
      const runUsage = event.usage;
      const error = new WorkflowError({
        code: event.error.code,
        message: event.error.message,
        details:
          runUsage === undefined
            ? event.error.details
            : mergeUsageDetails(event.error.details, runUsage),
        kind: event.error.kind,
        retryable: event.error.retryable,
        cause: event.error,
        stepID: step.id,
      });
      yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
      return { outcome: "failed", error, usage: runUsage };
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

  if (result.status === "aborted") return { outcome: "aborted", usage };

  if (result.status === "failed") {
    const error = new WorkflowError({
      code: "RUN_FAILED",
      message: `Workflow "${workflow.id}" step "${step.id}" failed`,
      details:
        usage === undefined
          ? result.error?.details
          : mergeUsageDetails(result.error?.details, usage),
      stepID: step.id,
    });
    yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
    return { outcome: "failed", error, usage };
  }

  const parsed = parseArtifact(step.produces, result.output);
  if (!parsed.ok) {
    const error = new WorkflowError({
      code: "ARTIFACT_VALIDATION_FAILED",
      message: parsed.message,
      details: usage === undefined ? undefined : mergeUsageDetails(undefined, usage),
      stepID: step.id,
    });
    yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
    return { outcome: "failed", error, usage };
  }

  if (step.capture !== undefined) {
    if (!result.repo) {
      const error = new WorkflowError({
        code: "REPO_STATE_FAILED",
        message: `Workflow "${workflow.id}" step "${step.id}" did not return captured repository state`,
        details: usage === undefined ? undefined : mergeUsageDetails(undefined, usage),
        stepID: step.id,
      });
      yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
      return { outcome: "failed", error, usage };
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
  return { outcome: "completed", usage };
}

async function* executeCommand(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  command: CommandDescriptor,
  input: WorkflowInput,
  artifacts: Record<string, unknown>,
  context: StepTag,
): AsyncGenerator<WorkflowEvent, StepResult> {
  const tagFields: StepTag = {};
  if (context.loopID !== undefined) tagFields.loopID = context.loopID;
  if (context.iteration !== undefined) tagFields.iteration = context.iteration;
  const readContext = { ...artifacts };

  if (command.when && !command.when({ input, artifacts: readContext })) {
    yield {
      type: "command.skipped",
      workflowID: workflow.id,
      commandID: command.id,
      ...tagFields,
    };
    return { outcome: "skipped" };
  }

  yield {
    type: "command.started",
    workflowID: workflow.id,
    commandID: command.id,
    ...tagFields,
  };

  let result: CommandResult;
  try {
    result = await foundry.runCommand({
      command: command.command,
      args: command.args,
      directory: input.directory ?? process.cwd(),
      cwd: command.cwd,
      timeoutMs: command.timeoutMs,
      signal: input.signal,
    });
  } catch (error) {
    if (input.signal?.aborted === true || isAbortError(error)) {
      return { outcome: "aborted" };
    }
    const cause = isFoundryError(error) ? error : undefined;
    const failure = new WorkflowError({
      code: cause?.code ?? "COMMAND_FAILED",
      message: cause?.message ?? (error instanceof Error ? error.message : String(error)),
      details: cause?.details,
      kind: cause?.kind,
      retryable: cause?.retryable,
      cause: error,
      stepID: command.id,
    });
    yield {
      type: "command.failed",
      workflowID: workflow.id,
      commandID: command.id,
      error: failure,
      ...tagFields,
    };
    return { outcome: "failed", error: failure };
  }

  if (input.signal?.aborted === true) return { outcome: "aborted" };

  if (result.timedOut) {
    const failure = new WorkflowError({
      code: "COMMAND_FAILED",
      kind: "environment",
      retryable: false,
      message: `Workflow "${workflow.id}" command "${command.id}" timed out`,
      details: commandResultToJson(result),
      stepID: command.id,
    });
    yield {
      type: "command.failed",
      workflowID: workflow.id,
      commandID: command.id,
      error: failure,
      ...tagFields,
    };
    return { outcome: "failed", error: failure };
  }

  if (command.produces.schema) {
    const parsed = command.produces.schema.safeParse(result);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const issuePath = issue.path.join(".");
      const location = issuePath ? `${issuePath}: ` : "";
      const failure = new WorkflowError({
        code: "ARTIFACT_VALIDATION_FAILED",
        message: `Artifact "${command.produces.name}" failed schema validation: ${location}${issue.message}`,
        stepID: command.id,
      });
      yield {
        type: "command.failed",
        workflowID: workflow.id,
        commandID: command.id,
        error: failure,
        ...tagFields,
      };
      return { outcome: "failed", error: failure };
    }
  }

  const failed = result.signal !== null || result.exitCode !== 0;
  if (failed && command.failOnError !== false) {
    const failure = new WorkflowError({
      code: "COMMAND_FAILED",
      kind: "environment",
      retryable: false,
      message: `Workflow "${workflow.id}" command "${command.id}" failed`,
      details: commandResultToJson(result),
      stepID: command.id,
    });
    yield {
      type: "command.failed",
      workflowID: workflow.id,
      commandID: command.id,
      error: failure,
      ...tagFields,
    };
    return { outcome: "failed", error: failure };
  }

  artifacts[command.produces.name] = result;
  yield {
    type: "command.completed",
    workflowID: workflow.id,
    commandID: command.id,
    artifact: { name: command.produces.name, value: result },
    failed,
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
  used: RunUsage,
  workflowStart: number,
): Promise<StepResult> {
  const generator = executeStep(foundry, workflow, step, input, artifacts, {
    parallelID,
    used,
    workflowStart,
  });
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
 * Re-validates the descriptor and the workflow budget at entry, so an invalid
 * or raw descriptor throws `FoundryError("INVALID_DESCRIPTOR")` before
 * `workflow.started` instead of yielding `workflow.failed`.
 *
 * In client mode a workflow containing a command node throws
 * `INVALID_DESCRIPTOR` before `workflow.started`, even when its `when`
 * predicate is false.
 */
export async function* streamWorkflow(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  input: WorkflowInput,
): AsyncIterable<WorkflowEvent> {
  workflow = defineWorkflow(workflow);
  if (input.budget !== undefined) {
    input = { ...input, budget: validateBudget(input.budget) };
  }
  if (foundry.mode === "client" && hasCommandNode(workflow)) {
    throw new WorkflowError({
      code: "INVALID_DESCRIPTOR",
      message: `Workflow "${workflow.id}" cannot contain command nodes in client mode`,
    });
  }
  const runID = newID("wf");
  const workflowStart = Date.now();
  const artifacts: Record<string, unknown> = {};
  const loops: Record<string, { iterations: number; converged: boolean }> = {};
  let workflowUsage = emptyRunUsage();

  yield { type: "workflow.started", workflowID: workflow.id, runID };

  for (const node of workflow.steps) {
    if (isLoop(node)) {
      yield { type: "loop.started", workflowID: workflow.id, loopID: node.id };
      let iterations = 0;
      let converged = false;

      for (;;) {
        yield { type: "loop.iteration", workflowID: workflow.id, loopID: node.id, iteration: iterations };

        for (const step of node.steps) {
          let stepResult: StepResult;
          if (isCommand(step)) {
            stepResult = yield* executeCommand(foundry, workflow, step, input, artifacts, {
              loopID: node.id,
              iteration: iterations,
            });
          } else {
            stepResult = yield* executeStep(foundry, workflow, step, input, artifacts, {
              loopID: node.id,
              iteration: iterations,
              used: workflowUsage,
              workflowStart,
            });
          }
          if (stepResult.outcome === "failed") {
            workflowUsage = addStepUsage(workflowUsage, stepResult);
            yield {
              type: "workflow.failed",
              workflowID: workflow.id,
              error: withWorkflowUsage(
                stepResult.error,
                aggregateUsage(workflowUsage, workflowStart),
              ),
            };
            return;
          }
          if (stepResult.outcome === "aborted") {
            workflowUsage = addStepUsage(workflowUsage, stepResult);
            yield {
              type: "workflow.completed",
              workflowID: workflow.id,
              result: abortedResult(
                workflow.id,
                artifacts,
                loops,
                aggregateUsage(workflowUsage, workflowStart),
              ),
            };
            return;
          }
          workflowUsage = addStepUsage(workflowUsage, stepResult);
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
      const used = workflowUsage;
      const branches = node.steps.map((step) =>
        runBranch(foundry, workflow, step, input, artifacts, queue, node.id, used, workflowStart),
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

      for (const result of results) {
        workflowUsage = addStepUsage(workflowUsage, result);
      }

      if (input.signal?.aborted || results.some((result) => result.outcome === "aborted")) {
        yield {
          type: "workflow.completed",
          workflowID: workflow.id,
          result: abortedResult(
            workflow.id,
            artifacts,
            loops,
            aggregateUsage(workflowUsage, workflowStart),
          ),
        };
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
        yield {
          type: "workflow.failed",
          workflowID: workflow.id,
          error: withWorkflowUsage(
            failures[0].error,
            aggregateUsage(workflowUsage, workflowStart),
          ),
        };
        return;
      }
      continue;
    }

    let stepResult: StepResult;
    if (isCommand(node)) {
      stepResult = yield* executeCommand(foundry, workflow, node, input, artifacts, {});
    } else {
      stepResult = yield* executeStep(foundry, workflow, node, input, artifacts, {
        used: workflowUsage,
        workflowStart,
      });
    }
    if (stepResult.outcome === "failed") {
      workflowUsage = addStepUsage(workflowUsage, stepResult);
      yield {
        type: "workflow.failed",
        workflowID: workflow.id,
        error: withWorkflowUsage(
          stepResult.error,
          aggregateUsage(workflowUsage, workflowStart),
        ),
      };
      return;
    }
    if (stepResult.outcome === "aborted") {
      workflowUsage = addStepUsage(workflowUsage, stepResult);
      yield {
        type: "workflow.completed",
        workflowID: workflow.id,
        result: abortedResult(
          workflow.id,
          artifacts,
          loops,
          aggregateUsage(workflowUsage, workflowStart),
        ),
      };
      return;
    }
    workflowUsage = addStepUsage(workflowUsage, stepResult);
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
      usage: aggregateUsage(workflowUsage, workflowStart),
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
