import { FoundryError, normalizeError } from "./errors";
import type { Attachment, RawEvent } from "./events";
import type { BridgePlugin } from "../bridge/plugin";
import type { RuntimeOptions } from "../config/config";

export interface HostSession {
  id: string;
}

export interface Host {
  sessions: {
    create(input: { location: { directory: string } }): Promise<HostSession>;
    prompt(input: { sessionID: string; text: string; files?: Attachment[] }): Promise<unknown>;
    switchAgent(input: { sessionID: string; agent: string }): Promise<unknown>;
    switchModel(input: {
      sessionID: string;
      model: { providerID: string; id: string };
    }): Promise<unknown>;
    wait(input: { sessionID: string }): Promise<unknown>;
  };
  events: {
    subscribe(input?: { signal?: AbortSignal }): AsyncIterable<RawEvent>;
  };
  close(): Promise<void>;
}

export async function createHost(
  options: RuntimeOptions | undefined,
  plugin: BridgePlugin,
): Promise<Host> {
  const mode = options?.mode ?? "embedded";
  try {
    if (mode === "embedded") {
      const { OpenCode } = await import("@opencode/sdk");
      const host = await OpenCode.create({ plugins: [plugin as never] });
      return host as unknown as Host;
    }
    throw new FoundryError({
      code: "RUNTIME_BOOT_FAILED",
      message: "Client runtime mode is not yet implemented",
    });
  } catch (error) {
    throw normalizeError(error, "RUNTIME_BOOT_FAILED", "Failed to start OpenCode runtime");
  }
}
