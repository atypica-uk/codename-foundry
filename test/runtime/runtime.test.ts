import { describe, expect, it } from "vitest";
import {
  adaptClientToHost,
  adaptEmbeddedToHost,
  type EmbeddedLike,
} from "../../src/runtime/runtime";

function fakeClient() {
  const seen: Array<{ method: string; input: unknown }> = [];
  const modelCalls: Array<{ input: unknown; requestOptions: unknown }> = [];
  const removeCalls: Array<{ input: unknown; requestOptions: unknown }> = [];
  const client = {
    session: {
      create: async (input: unknown) => {
        seen.push({ method: "create", input });
        return { id: "ses_x" };
      },
      prompt: async (input: unknown) => {
        seen.push({ method: "prompt", input });
      },
      switchAgent: async (input: unknown) => {
        seen.push({ method: "switchAgent", input });
      },
      switchModel: async (input: unknown) => {
        seen.push({ method: "switchModel", input });
      },
      wait: async (input: unknown) => {
        seen.push({ method: "wait", input });
      },
      remove: async (input: unknown, requestOptions?: unknown) => {
        removeCalls.push({ input, requestOptions });
      },
    },
    model: {
      list: async (input: unknown, requestOptions?: unknown) => {
        modelCalls.push({ input, requestOptions });
        return { data: [{ providerID: "p", modelID: "m" }] };
      },
    },
    event: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          yield { type: "session.text.delta", data: { sessionID: "ses_x", delta: "hi" } };
        },
      }),
    },
  };
  return { client, seen, modelCalls, removeCalls };
}

function fakeEmbedded() {
  const modelCalls: Array<{ input: unknown; requestOptions: unknown }> = [];
  const removeCalls: unknown[] = [];
  const embedded: EmbeddedLike = {
    sessions: {
      create: async () => ({ id: "ses_x" }),
      prompt: async () => {},
      switchAgent: async () => {},
      switchModel: async () => {},
      wait: async () => {},
      remove: async (input) => {
        removeCalls.push(input);
      },
    },
    events: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {},
      }),
    },
    model: {
      list: async (input, requestOptions) => {
        modelCalls.push({ input, requestOptions });
        return { data: [{ providerID: "p", modelID: "m" }] };
      },
    },
    close: async () => {},
  };
  return { embedded, modelCalls, removeCalls };
}

describe("adaptClientToHost", () => {
  it("forwards each session call and its input to the client", async () => {
    const { client, seen } = fakeClient();
    const host = adaptClientToHost(client as never);

    const session = await host.sessions.create({ location: { directory: "/tmp" } });
    expect(session.id).toBe("ses_x");
    await host.sessions.prompt({ sessionID: session.id, text: "hi" });
    await host.sessions.switchAgent({ sessionID: session.id, agent: "a" });
    await host.sessions.switchModel({ sessionID: session.id, model: { providerID: "p", id: "m" } });
    await host.sessions.wait({ sessionID: session.id });

    expect(seen).toEqual([
      { method: "create", input: { location: { directory: "/tmp" } } },
      { method: "prompt", input: { sessionID: "ses_x", text: "hi" } },
      { method: "switchAgent", input: { sessionID: "ses_x", agent: "a" } },
      { method: "switchModel", input: { sessionID: "ses_x", model: { providerID: "p", id: "m" } } },
      { method: "wait", input: { sessionID: "ses_x" } },
    ]);
  });

  it("maps model listing and session removal", async () => {
    const { client, modelCalls, removeCalls } = fakeClient();
    const host = adaptClientToHost(client as never);
    const controller = new AbortController();

    await host.sessions.remove?.({ sessionID: "ses_x" });
    const models = await host.models?.list({
      location: { directory: "/tmp" },
      signal: controller.signal,
    });

    expect(models).toEqual([{ providerID: "p", modelID: "m" }]);
    expect(removeCalls).toEqual([{ input: { sessionID: "ses_x" }, requestOptions: undefined }]);
    expect(modelCalls).toEqual([
      {
        input: { location: { directory: "/tmp" } },
        requestOptions: { signal: controller.signal },
      },
    ]);
  });

  it("maps client.event.subscribe onto Host.events.subscribe", async () => {
    const { client } = fakeClient();
    const host = adaptClientToHost(client as never);
    const seen: string[] = [];
    for await (const event of host.events.subscribe()) {
      seen.push(event.type);
    }
    expect(seen).toEqual(["session.text.delta"]);
  });

  it("returns a host whose close resolves", async () => {
    const { client } = fakeClient();
    const host = adaptClientToHost(client as never);
    await expect(host.close()).resolves.toBeUndefined();
  });
});

describe("adaptEmbeddedToHost", () => {
  it("maps model listing and passes session removal through", async () => {
    const { embedded, modelCalls, removeCalls } = fakeEmbedded();
    const host = adaptEmbeddedToHost(embedded);
    const controller = new AbortController();

    const models = await host.models?.list({
      location: { directory: "/tmp" },
      signal: controller.signal,
    });
    await host.sessions.remove?.({ sessionID: "ses_x" });

    expect(models).toEqual([{ providerID: "p", modelID: "m" }]);
    expect(modelCalls).toEqual([
      {
        input: { location: { directory: "/tmp" } },
        requestOptions: { signal: controller.signal },
      },
    ]);
    expect(removeCalls).toEqual([{ sessionID: "ses_x" }]);
  });
});
