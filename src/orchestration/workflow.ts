import { FoundryError } from "../runtime/errors";
import type { Attachment } from "../runtime/events";
import type { ArtifactSpec } from "./artifacts";

export interface WorkflowInput {
  prompt: string;
  directory?: string;
  files?: Attachment[];
  signal?: AbortSignal;
}

export interface StepPromptContext {
  input: WorkflowInput;
  artifacts: Readonly<Record<string, unknown>>;
}

export interface StepDescriptor {
  id: string;
  agent: string;
  consumes?: string[];
  produces: ArtifactSpec;
  prompt: (ctx: StepPromptContext) => string;
  when?: (ctx: StepPromptContext) => boolean;
}

export interface WorkflowDescriptor {
  id: string;
  description?: string;
  steps: StepDescriptor[];
  output?: string | string[];
}

function invalid(message: string): never {
  throw new FoundryError({ code: "INVALID_DESCRIPTOR", message });
}

export function defineWorkflow(workflow: WorkflowDescriptor): WorkflowDescriptor {
  if (typeof workflow.id !== "string" || workflow.id.length === 0) {
    invalid("Workflow id is required");
  }
  if (!Array.isArray(workflow.steps) || workflow.steps.length === 0) {
    invalid(`Workflow "${workflow.id}" must have at least one step`);
  }
  const stepIds = new Set<string>();
  const produced = new Set<string>();
  for (const step of workflow.steps) {
    if (!step || typeof step !== "object") invalid("Step entry must be an object");
    if (typeof step.id !== "string" || step.id.length === 0) invalid("Step id is required");
    if (stepIds.has(step.id)) invalid(`Duplicate step id "${step.id}"`);
    stepIds.add(step.id);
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
    if (produced.has(step.produces.name)) invalid(`Duplicate artifact "${step.produces.name}"`);
    for (const name of step.consumes ?? []) {
      if (!produced.has(name)) {
        invalid(`Step "${step.id}" consumes artifact "${name}" not produced by an earlier step`);
      }
    }
    produced.add(step.produces.name);
  }
  if (workflow.output !== undefined) {
    const names = Array.isArray(workflow.output) ? workflow.output : [workflow.output];
    for (const name of names) {
      if (!produced.has(name)) invalid(`Workflow output "${name}" is not produced by any step`);
    }
  }
  return workflow;
}
