import type { AgentDescriptor } from "../descriptors/agent";
import type { ModelPolicy } from "../descriptors/model";
import type { ToolDescriptor } from "../descriptors/tool";

export type RuntimeOptions =
  | { mode: "embedded" }
  | { mode: "client"; baseURL: string; headers?: Record<string, string> };

export type AgentsConfig = AgentDescriptor[] | string;

export interface FoundryConfig {
  modelPolicy: ModelPolicy;
  agents?: AgentsConfig;
  tools?: ToolDescriptor[];
  runtime?: RuntimeOptions;
}

export function defineConfig(config: FoundryConfig): FoundryConfig {
  return config;
}
