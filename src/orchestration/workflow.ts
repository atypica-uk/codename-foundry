import { FoundryError } from "../runtime/errors";
import { validateBudget, type Budget } from "../runtime/budget";
import type { CapabilitySet } from "../runtime/capabilities";
import type { Attachment } from "../runtime/events";
import { validateRepoCapture, type RepoCapture } from "../runtime/repoState";
import type { ArtifactSpec } from "./artifacts";

/** Input to a workflow run. */
export interface WorkflowInput {
  prompt: string;
  directory?: string;
  files?: Attachment[];
  signal?: AbortSignal;
  /** Narrow every step's capabilities; step capabilities are intersected with this baseline. */
  capabilities?: CapabilitySet;
  /** Limits for the whole workflow; step budgets compose narrow-only with the remaining workflow budget. */
  budget?: Budget;
}

/** Context passed to step prompts and predicates: the workflow input and latest artifacts. */
export interface WorkflowContext {
  input: WorkflowInput;
  artifacts: Readonly<Record<string, unknown>>;
}

/** Alias of `WorkflowContext`. */
export type StepPromptContext = WorkflowContext;

/** A single agent step: consumes/produces artifacts, builds a prompt, optionally skipped by `when`. */
export interface StepDescriptor {
  id: string;
  agent: string;
  consumes?: string[];
  produces: ArtifactSpec;
  prompt: (ctx: WorkflowContext) => string;
  when?: (ctx: WorkflowContext) => boolean;
  /** Narrow this step's capabilities; resolved after `when` and intersected with the workflow baseline. */
  capabilities?: CapabilitySet | ((ctx: WorkflowContext) => CapabilitySet);
  /** Limits for this step's run, composed narrow-only with the remaining workflow budget. */
  budget?: Budget;
  /**
   * Capture the repository state after this step and store it as the
   * `<step.id>.repo` artifact. Isolated mode only: it is rejected at run time,
   * before `when`. Rejected inside a `parallel` node. In a loop the capture
   * happens after the step each iteration and overwrites the artifact, so place
   * the capturing step last: a skipped final iteration leaves the previous
   * artifact. `"all"` selects every field.
   */
  capture?: RepoCapture[] | "all";
}

/** A loop node: repeats its steps until `until` returns true (bounded by `maxIterations`). */
export interface LoopDescriptor {
  type: "loop";
  id: string;
  until: (ctx: WorkflowContext) => boolean;
  maxIterations: number;
  steps: StepDescriptor[];
}

/** A parallel node: runs its branches concurrently and waits for all to settle. */
export interface ParallelDescriptor {
  type: "parallel";
  id: string;
  /**
   * Branches share the workflow's remaining budget at group start, so the group
   * can overshoot by the runs already in flight.
   */
  steps: StepDescriptor[];
}

/** A workflow node: a step, a loop, or a parallel group. */
export type WorkflowNode = StepDescriptor | LoopDescriptor | ParallelDescriptor;

/** A declarative workflow definition. */
export interface WorkflowDescriptor {
  id: string;
  description?: string;
  steps: WorkflowNode[];
  output?: string | string[];
}

function invalid(message: string): never {
  throw new FoundryError({ code: "INVALID_DESCRIPTOR", message });
}

function isLoop(node: WorkflowNode): node is LoopDescriptor {
  return (node as LoopDescriptor).type === "loop";
}

function isParallel(node: WorkflowNode): node is ParallelDescriptor {
  return (node as ParallelDescriptor).type === "parallel";
}

/** Validates and returns a `WorkflowDescriptor`; throws `FoundryError("INVALID_DESCRIPTOR")` on invalid input. */
export function defineWorkflow(workflow: WorkflowDescriptor): WorkflowDescriptor {
  if (typeof workflow.id !== "string" || workflow.id.length === 0) {
    invalid("Workflow id is required");
  }
  if (!Array.isArray(workflow.steps) || workflow.steps.length === 0) {
    invalid(`Workflow "${workflow.id}" must have at least one step`);
  }

  const ids = new Set<string>();
  const known = new Set<string>();
  const reserved = new Set<string>();

  const collectReserved = (nodes: unknown): void => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      const record = node as Record<string, unknown>;
      if (
        record.type !== "loop" &&
        record.type !== "parallel" &&
        typeof record.id === "string" &&
        record.id.length > 0 &&
        record.capture !== undefined
      ) {
        reserved.add(`${record.id}.repo`);
      }
      collectReserved(record.steps);
    }
  };
  collectReserved(workflow.steps);

  const validateStepShape = (step: StepDescriptor): void => {
    if (!step || typeof step !== "object") invalid("Step entry must be an object");
    if (typeof step.id !== "string" || step.id.length === 0) invalid("Step id is required");
    if (ids.has(step.id)) invalid(`Duplicate id "${step.id}"`);
    ids.add(step.id);
    if (typeof step.agent !== "string" || step.agent.length === 0) {
      invalid(`Step "${step.id}" requires an agent`);
    }
    if (typeof step.prompt !== "function") invalid(`Step "${step.id}" requires a prompt function`);
    if (step.when !== undefined && typeof step.when !== "function") {
      invalid(`Step "${step.id}" when must be a function`);
    }
    if (
      step.capabilities !== undefined &&
      typeof step.capabilities !== "function" &&
      (typeof step.capabilities !== "object" ||
        step.capabilities === null ||
        Array.isArray(step.capabilities))
    ) {
      invalid(`Step "${step.id}" capabilities must be a capability set or a function`);
    }
    if (step.budget !== undefined) {
      try {
        validateBudget(step.budget);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        invalid(`Step "${step.id}" has invalid budget: ${detail}`);
      }
    }
    if (!step.produces || typeof step.produces.name !== "string" || step.produces.name.length === 0) {
      invalid(`Step "${step.id}" requires produces.name`);
    }
    if (step.capture !== undefined) {
      try {
        validateRepoCapture(step.capture);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        invalid(`Step "${step.id}" has invalid capture: ${detail}`);
      }
    }
    if (reserved.has(step.produces.name)) {
      invalid(
        `Step "${step.id}" produces artifact "${step.produces.name}" which is reserved for repository state`,
      );
    }
  };

  const checkConsumes = (step: StepDescriptor, available: Set<string>): void => {
    for (const name of step.consumes ?? []) {
      if (!available.has(name)) {
        invalid(`Step "${step.id}" consumes artifact "${name}" which is not available`);
      }
    }
  };

  const topScope = new Set<string>();
  for (const node of workflow.steps) {
    if (!node || typeof node !== "object") invalid("Workflow entry must be an object");

    if (isLoop(node)) {
      if (typeof node.id !== "string" || node.id.length === 0) invalid("Loop id is required");
      if (ids.has(node.id)) invalid(`Duplicate id "${node.id}"`);
      ids.add(node.id);
      if ((node as { capture?: unknown }).capture !== undefined) {
        invalid(`Loop "${node.id}" cannot capture repository state`);
      }
      if (typeof node.until !== "function") invalid(`Loop "${node.id}" requires an until function`);
      if (!Number.isInteger(node.maxIterations) || node.maxIterations < 1) {
        invalid(`Loop "${node.id}" requires maxIterations to be a positive integer`);
      }
      if (!Array.isArray(node.steps) || node.steps.length === 0) {
        invalid(`Loop "${node.id}" must have at least one step`);
      }
      const bodyScope = new Set<string>();
      for (const bodyStep of node.steps) {
        if (isLoop(bodyStep as unknown as WorkflowNode) || isParallel(bodyStep as unknown as WorkflowNode)) {
          invalid(`Loop "${node.id}" must not contain nested nodes`);
        }
        validateStepShape(bodyStep);
        if (bodyScope.has(bodyStep.produces.name)) {
          invalid(`Duplicate artifact "${bodyStep.produces.name}" in the same scope`);
        }
        checkConsumes(bodyStep, known);
        bodyScope.add(bodyStep.produces.name);
        known.add(bodyStep.produces.name);
        if (bodyStep.capture !== undefined) known.add(`${bodyStep.id}.repo`);
      }
      continue;
    }

    if (isParallel(node)) {
      if (typeof node.id !== "string" || node.id.length === 0) invalid("Parallel id is required");
      if (ids.has(node.id)) invalid(`Duplicate id "${node.id}"`);
      ids.add(node.id);
      if ((node as { capture?: unknown }).capture !== undefined) {
        invalid(`Parallel "${node.id}" cannot capture repository state`);
      }
      if (!Array.isArray(node.steps) || node.steps.length === 0) {
        invalid(`Parallel "${node.id}" must have at least one step`);
      }
      const groupScope = new Set<string>();
      for (const branch of node.steps) {
        if (isLoop(branch as unknown as WorkflowNode) || isParallel(branch as unknown as WorkflowNode)) {
          invalid(`Parallel "${node.id}" must not contain nested nodes`);
        }
        validateStepShape(branch);
        if (branch.capture !== undefined) {
          invalid(
            `Parallel "${node.id}" branch "${branch.id}" cannot capture repository state`,
          );
        }
        if (groupScope.has(branch.produces.name) || known.has(branch.produces.name)) {
          invalid(`Parallel "${node.id}" branch "${branch.id}" artifact "${branch.produces.name}" is already produced`);
        }
        checkConsumes(branch, known);
        groupScope.add(branch.produces.name);
      }
      for (const name of groupScope) known.add(name);
      continue;
    }

    validateStepShape(node);
    if (topScope.has(node.produces.name)) {
      invalid(`Duplicate artifact "${node.produces.name}" in the same scope`);
    }
    checkConsumes(node, known);
    topScope.add(node.produces.name);
    known.add(node.produces.name);
    if (node.capture !== undefined) known.add(`${node.id}.repo`);
  }

  if (workflow.output !== undefined) {
    const names = Array.isArray(workflow.output) ? workflow.output : [workflow.output];
    for (const name of names) {
      if (!known.has(name)) invalid(`Workflow output "${name}" is not produced by any step`);
    }
  }
  return workflow;
}
