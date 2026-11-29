import { FoundryError } from "../runtime/errors";
import type { Attachment } from "../runtime/events";
import type { ArtifactSpec } from "./artifacts";

export interface WorkflowInput {
  prompt: string;
  directory?: string;
  files?: Attachment[];
  signal?: AbortSignal;
}

export interface WorkflowContext {
  input: WorkflowInput;
  artifacts: Readonly<Record<string, unknown>>;
}

export type StepPromptContext = WorkflowContext;

export interface StepDescriptor {
  id: string;
  agent: string;
  consumes?: string[];
  produces: ArtifactSpec;
  prompt: (ctx: WorkflowContext) => string;
  when?: (ctx: WorkflowContext) => boolean;
}

export interface LoopDescriptor {
  type: "loop";
  id: string;
  until: (ctx: WorkflowContext) => boolean;
  maxIterations: number;
  steps: StepDescriptor[];
}

export type WorkflowNode = StepDescriptor | LoopDescriptor;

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

export function defineWorkflow(workflow: WorkflowDescriptor): WorkflowDescriptor {
  if (typeof workflow.id !== "string" || workflow.id.length === 0) {
    invalid("Workflow id is required");
  }
  if (!Array.isArray(workflow.steps) || workflow.steps.length === 0) {
    invalid(`Workflow "${workflow.id}" must have at least one step`);
  }

  const ids = new Set<string>();
  const known = new Set<string>();

  const validateStep = (step: StepDescriptor, scopeProduced: Set<string>): void => {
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
    if (!step.produces || typeof step.produces.name !== "string" || step.produces.name.length === 0) {
      invalid(`Step "${step.id}" requires produces.name`);
    }
    if (scopeProduced.has(step.produces.name)) {
      invalid(`Duplicate artifact "${step.produces.name}" in the same scope`);
    }
    for (const name of step.consumes ?? []) {
      if (!known.has(name)) {
        invalid(`Step "${step.id}" consumes artifact "${name}" which is not available`);
      }
    }
    scopeProduced.add(step.produces.name);
    known.add(step.produces.name);
  };

  const topScope = new Set<string>();
  for (const node of workflow.steps) {
    if (!node || typeof node !== "object") invalid("Workflow entry must be an object");
    if (isLoop(node)) {
      if (typeof node.id !== "string" || node.id.length === 0) invalid("Loop id is required");
      if (ids.has(node.id)) invalid(`Duplicate id "${node.id}"`);
      ids.add(node.id);
      if (typeof node.until !== "function") invalid(`Loop "${node.id}" requires an until function`);
      if (!Number.isInteger(node.maxIterations) || node.maxIterations < 1) {
        invalid(`Loop "${node.id}" requires maxIterations to be a positive integer`);
      }
      if (!Array.isArray(node.steps) || node.steps.length === 0) {
        invalid(`Loop "${node.id}" must have at least one step`);
      }
      const bodyScope = new Set<string>();
      for (const bodyStep of node.steps) {
        if (isLoop(bodyStep as unknown as WorkflowNode)) {
          invalid(`Loop "${node.id}" must not contain nested loops`);
        }
        validateStep(bodyStep, bodyScope);
      }
    } else {
      validateStep(node, topScope);
    }
  }

  if (workflow.output !== undefined) {
    const names = Array.isArray(workflow.output) ? workflow.output : [workflow.output];
    for (const name of names) {
      if (!known.has(name)) invalid(`Workflow output "${name}" is not produced by any step`);
    }
  }
  return workflow;
}
