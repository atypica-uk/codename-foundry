import { describe, expect, it } from "vitest";
import { adaptClientToHost } from "../../src/runtime/runtime";

function fakeClient() {
  const calls: string[] = [];
  const client = {
    session: {
      create: async () => {
        calls.push("create");
        return { id: "ses_x" };
      },
      prompt: async () => {
        calls.push("prompt");
      },
      switchAgent: async () => {
        calls.push("switchAgent");
      },
      switchModel: async () => {
        calls.push("switchModel");
      },
      wait: async () => {
        calls.push("wait");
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
  return { client, calls };
}

describe("adaptClientToHost", () => {
  it("maps the client session surface onto Host.sessions", async () => {
    const { client, calls } = fakeClient();
    const host = adaptClientToHost(client as never);
    const session = await host.sessions.create({ location: { directory: "/tmp" } });
    expect(session.id).toBe("ses_x");
    await host.sessions.prompt({ sessionID: session.id, text: "hi" });
    await host.sessions.switchAgent({ sessionID: session.id, agent: "a" });
    await host.sessions.switchModel({ sessionID: session.id, model: { providerID: "p", id: "m" } });
    await host.sessions.wait({ sessionID: session.id });
    expect(calls).toEqual(["create", "prompt", "switchAgent", "switchModel", "wait"]);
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
