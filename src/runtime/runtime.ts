import { normalizeError } from "./errors";
import type { Attachment, RawEvent } from "./events";
import type { BridgePlugin } from "../bridge/plugin";
import type { RuntimeOptions } from "../config/config";
import type { OpenCodeClient } from "@opencode/client";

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

interface ClientLike {
  session: {
    create(input: { location: { directory: string } }): Promise<HostSession>;
    prompt(input: { sessionID: string; text: string; files?: Attachment[] }): Promise<unknown>;
    switchAgent(input: { sessionID: string; agent: string }): Promise<unknown>;
    switchModel(input: {
      sessionID: string;
      model: { providerID: string; id: string };
    }): Promise<unknown>;
    wait(input: { sessionID: string }): Promise<unknown>;
  };
  event: {
    subscribe(input?: { signal?: AbortSignal }): AsyncIterable<RawEvent>;
  };
}

const _clientLikeCompatibility: OpenCodeClient extends ClientLike ? true : never = true;
void _clientLikeCompatibility;

export function adaptClientToHost(client: ClientLike): Host {
  return {
    sessions: {
      create: (input) => client.session.create(input),
      prompt: (input) => client.session.prompt(input),
      switchAgent: (input) => client.session.switchAgent(input),
      switchModel: (input) => client.session.switchModel(input),
      wait: (input) => client.session.wait(input),
    },
    events: {
      subscribe: (input) => client.event.subscribe(input),
    },
    close: async () => {},
  };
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
    const clientOptions = options && options.mode === "client" ? options : undefined;
    const clientModule = (await import("@opencode/client")) as unknown as {
      OpenCode: {
        make(input: { baseUrl: string; headers?: Record<string, string> }): ClientLike;
      };
    };
    const client = clientModule.OpenCode.make({
      baseUrl: clientOptions?.baseURL ?? "",
      headers: clientOptions?.headers,
    });
    return adaptClientToHost(client);
  } catch (error) {
    throw normalizeError(error, "RUNTIME_BOOT_FAILED", "Failed to start OpenCode runtime");
  }
}
