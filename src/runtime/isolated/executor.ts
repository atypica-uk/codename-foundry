import type { CommandResult } from "../command";

/** A list result that may be returned directly or wrapped in an SDK `data` envelope. */
export type ReadinessList<T> = readonly T[] | { readonly data: readonly T[] };

/** The agent fields readiness needs. */
export interface ReadinessAgent {
  id: string;
}

/** The plugin fields readiness needs; the guard must report `active`. */
export interface ReadinessPlugin {
  id?: string;
  state: { status: "active" | "failed" };
}

/** The model fields readiness needs. */
export interface ReadinessModel {
  providerID: string;
  modelID: string;
}

/** The authenticated OpenCode surface polled before a run may start. */
export interface ReadinessClient {
  agent: {
    list(input: {
      location: { directory: string };
    }): Promise<ReadinessList<ReadinessAgent>>;
  };
  plugin: {
    list(input: {
      location: { directory: string };
    }): Promise<ReadinessList<ReadinessPlugin>>;
  };
  model: {
    list(input: {
      location: { directory: string };
    }): Promise<ReadinessList<ReadinessModel>>;
  };
}

/** The captured result of one command run inside the agent container. */
export type ExecOutput = Omit<CommandResult, "cwd">;

/** The input to one command run inside the agent container. */
export interface ExecInput {
  command: string;
  args: readonly string[];
  /** The working directory inside the agent container. */
  cwd: string;
  /** The command deadline in milliseconds. */
  timeoutMs: number;
  signal?: AbortSignal;
}

/** The host-side seam Task 2 implements over a container set. */
export interface Executor {
  start(): Promise<{
    baseURL: string;
    headers: Record<string, string>;
    serverPassword: string;
    controlToken: string;
    ipcDir: string;
    socketPath: string;
    controlSocketPath: string;
    networkName: string;
    waitReady(client: ReadinessClient): Promise<void>;
  }>;
  exec(input: ExecInput): Promise<ExecOutput>;
  close(): Promise<void>;
}
