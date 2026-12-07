import type { ToolResult } from "../descriptors/tool";
import type { WorkflowEvent } from "../orchestration/events";
import type { FoundryError } from "../runtime/errors";
import type { FoundryEvent } from "../runtime/events";
import type { JSONSchema } from "../types";

/** The plugin contract version accepted by this release. */
export const PLUGIN_API_VERSION = 1 as const;

/** The auth scheme the isolated proxy uses for one provider route. */
export type ProviderAuth =
  | { type: "bearer" }
  | { type: "header"; header: string; headers?: Record<string, string> }
  | { type: "query"; parameter: string }
  | { type: "none" };

/** A static API key, or a host-side source that can mint and refresh a token. */
export type CredentialSource =
  | string
  | {
      getToken(context: { signal: AbortSignal }): Promise<{
        token: string;
        expiresAt?: Date;
      }>;
    };

/** One provider route contributed by a plugin. */
export interface ProviderRoute {
  /** The providerID used by the model policy and agent descriptors. */
  providerID: string;
  /** The upstream base URL; http(s) only, without credentials, query or fragment. */
  baseURL: string;
  /** The proxy model paths this route allows. */
  modelPaths: string[];
  /** How the proxy authenticates the upstream request. */
  auth: ProviderAuth;
  /** Required when auth is not `none`; a static key or a refreshing source. */
  credential?: CredentialSource;
}

/** Context passed to a brokered tool handler running on the host. */
export interface BrokeredToolContext {
  /** Aborts on caller abort, budget stop, deadline, or channel loss. */
  signal: AbortSignal;
  /** The run that invoked the tool. */
  runID: string;
  /** The OpenCode session that invoked the tool. */
  sessionID: string;
  /** The agent descriptor resolved by the host for that session. */
  agentID: string;
  /** The unique id of this tool call. */
  callID: string;
  /** Best-effort progress; frames may be dropped after the call ends. */
  progress(status: string): void;
}

/** One tool whose handler runs outside the agent container. */
export interface BrokeredTool {
  /** The model-visible tool name; it must not shadow a built-in or custom tool. */
  name: string;
  /** The model-visible description. */
  description: string;
  /** The JSON Schema for the tool input. */
  input: JSONSchema;
  /** Runs host-side and holds its own credentials and egress policy. */
  execute(input: unknown, context: BrokeredToolContext): Promise<ToolResult>;
  /** An optional OpenCode tool namespace. */
  namespace?: string;
  /** A declarative egress policy for auditing and first-party helpers. */
  egress?: { hosts: string[]; methods?: string[] };
  /** The call deadline; default 30_000, hard maximum 300_000. */
  timeoutMs?: number;
  /** The input size bound; default 64 KiB, hard maximum 1 MiB. */
  maxInputBytes?: number;
  /** The output size bound; default 256 KiB, hard maximum 4 MiB. */
  maxOutputBytes?: number;
}

/** A named step in the isolated executor boot timeline. */
export type ExecutorStep =
  | "image"
  | "reap"
  | "network"
  | "proxy"
  | "broker"
  | "agent"
  | "readiness"
  | "control"
  | "models";

/** A lifecycle event emitted by the isolated executor. */
export type ExecutorEvent =
  | { type: "executor.step.started"; executorID: string; step: ExecutorStep }
  | {
      type: "executor.step.completed";
      executorID: string;
      step: ExecutorStep;
      durationMs: number;
    }
  | {
      type: "executor.step.failed";
      executorID: string;
      step: ExecutorStep;
      durationMs: number;
      error: FoundryError;
    };

/** The event streams an `EventSink` can subscribe to. */
export type SinkScope = "run" | "workflow" | "executor";

/** One event delivered to a plugin sink. */
export type SinkEvent =
  | {
      scope: "run";
      /** Always present, including a failure before `run.started`. */
      runID: string;
      /** Present when the run is a workflow step or verify run. */
      workflowID?: string;
      stepID?: string;
      parallelID?: string;
      event: FoundryEvent;
    }
  | { scope: "workflow"; event: WorkflowEvent }
  | { scope: "executor"; event: ExecutorEvent };

/** A synchronous, observer-only subscriber to runtime lifecycle events. */
export interface EventSink {
  /** Stable within the plugin; unique across plugins. */
  id: string;
  /** Omitted means every scope. */
  scopes?: readonly SinkScope[];
  /** Exact `event.type` filter; omitted means every type in scope. */
  types?: readonly string[];
  /** Must not block; async work is the sink's responsibility. */
  onEvent(event: SinkEvent): void;
  /** Isolated diagnostics; a throw here is swallowed. */
  onError?(error: unknown, event: SinkEvent): void;
  /** Flush or close at `Foundry.close()`; bounded and error-isolated. */
  close?(): void | Promise<void>;
}

/** One installed plugin. A plugin must declare at least one section. */
export interface FoundryPlugin {
  /** Stable identity, e.g. "atypica.vertex"; unique across the config. */
  id: string;
  /** The contract version accepted by this release. */
  apiVersion: 1;
  /** Provider routes contributed by the plugin. */
  providerRoutes?: ProviderRoute[];
  /** Tools whose handlers run outside the agent container. */
  brokeredTools?: BrokeredTool[];
  /** Lifecycle event subscribers. */
  sinks?: EventSink[];
}
