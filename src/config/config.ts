import type { AgentDescriptor } from "../descriptors/agent";
import type { ModelPolicy } from "../descriptors/model";
import type { ToolDescriptor } from "../descriptors/tool";
import type { RetryConfig } from "../runtime/resilience";

/** Options for the credential-free container runtime; the agent has no network and uses an executor-owned Unix-socket IPC directory. */
export interface IsolatedRuntimeOptions {
  mode: "isolated";
  image?: string;
  containerCommand?: string;
  workspace?: string;
  proxy?: {
    providerBaseURLs?: Record<string, string>;
    credentials?: Record<string, string>;
  };
}

/** How the foundation connects to OpenCode: an embedded in-process host, a client to an external server, or an isolated container. */
export type RuntimeOptions =
  | { mode: "embedded" }
  | { mode: "client"; baseURL: string; headers?: Record<string, string> }
  | IsolatedRuntimeOptions;

/** Agents as inline descriptors or a directory of markdown agents. */
export type AgentsConfig = AgentDescriptor[] | string;

/** The top-level configuration for `createFoundry`. */
export interface FoundryConfig {
  modelPolicy: ModelPolicy;
  agents?: AgentsConfig;
  tools?: ToolDescriptor[];
  runtime?: RuntimeOptions;
  /** Check every configured model against the host before the first run in a directory. Defaults to `true`. */
  validateModels?: boolean;
  /** Retry policy for transient run failures; resolved against the defaults at creation. */
  retry?: Partial<RetryConfig>;
}

/** Returns a typed `FoundryConfig` unchanged. */
export function defineConfig(config: FoundryConfig): FoundryConfig {
  return config;
}
