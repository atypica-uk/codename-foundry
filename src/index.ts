/** The library version. */
export const VERSION = "0.0.0";

export type { Json, JSONSchema } from "./types";

export { defineAgent, type AgentDescriptor } from "./descriptors/agent";
export {
  defineTool,
  type ToolDescriptor,
  type ToolResult,
  type ToolContext,
} from "./descriptors/tool";
export {
  defineModelPolicy,
  resolveModel,
  type ModelPolicy,
  type ModelRef,
  type ModelTier,
  type ConcreteModel,
} from "./descriptors/model";
export type { PermissionRule } from "./descriptors/permission";

export {
  defineConfig,
  type FoundryConfig,
  type RuntimeOptions,
  type AgentsConfig,
} from "./config/config";

export { loadAgents } from "./loader/loadAgents";

export { createFoundry, type Foundry } from "./runtime/foundry";
export {
  FoundryError,
  isFoundryError,
  type FoundryErrorCode,
  type FoundryErrorOptions,
} from "./runtime/errors";
export type {
  FoundryEvent,
  RunInput,
  RunResult,
  RunStatus,
  RunUsage,
  Attachment,
} from "./runtime/events";

export {
  defineWorkflow,
  type WorkflowDescriptor,
  type WorkflowNode,
  type StepDescriptor,
  type LoopDescriptor,
  type ParallelDescriptor,
  type WorkflowContext,
  type StepPromptContext,
} from "./orchestration/workflow";
export { runWorkflow, streamWorkflow } from "./orchestration/run";
export { WorkflowError } from "./orchestration/errors";
export type { WorkflowInput, WorkflowResult, WorkflowEvent } from "./orchestration/events";
export type { ArtifactSpec } from "./orchestration/artifacts";
