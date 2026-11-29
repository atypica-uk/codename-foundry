import { describe, expect, it } from "vitest";
import { adaptClientToHost } from "../../src/runtime/runtime";

function fakeClient() {
  const seen: Array<{ method: string; input: unknown }> = [];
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
    },
    event: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          yield { type: "session.text.delta", data: { sessionID: "ses_x", delta: "hi" } };
        },
      }),
    },
  };
  return { client, seen };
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
