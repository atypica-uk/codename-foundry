import { describe, expect, it } from "vitest";
import { createFoundry } from "../../src/runtime/foundry";
import { defineAgent } from "../../src/descriptors/agent";
import type { FoundryEvent } from "../../src/runtime/events";

const policy = {
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "big" },
  },
  defaultTier: "balanced" as const,
};

function fakeHost() {
  const raw = [
    { type: "session.text.delta", sessionID: "ses_1", data: { sessionID: "ses_1", delta: "hi" } },
    { type: "session.text.delta", sessionID: "ses_1", data: { sessionID: "ses_1", delta: " there" } },
  ];
  let closed = false;
  const host = {
    sessions: {
      create: async () => ({ id: "ses_1" }),
      prompt: async () => {},
      switchAgent: async () => {},
      switchModel: async () => {},
    },
    events: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          for (const event of raw) yield event;
        },
      }),
    },
    async close() {
      closed = true;
    },
  };
  return { host, isClosed: () => closed };
}

describe("createFoundry (embedded via injected host)", () => {
  it("builds an agent catalog keyed by id", async () => {
    const agents = [defineAgent({ id: "architect", description: "d", system: "s" })];
    const { host } = fakeHost();
    const foundry = await createFoundry({ modelPolicy: policy, agents }, { __host: host } as never);
    expect([...foundry.agents.keys()]).toEqual(["architect"]);
  });

  it("streams text deltas then a completed result", async () => {
    const agents = [defineAgent({ id: "architect", description: "d", system: "s" })];
    const { host } = fakeHost();
    const foundry = await createFoundry({ modelPolicy: policy, agents }, { __host: host } as never);

    const events: FoundryEvent[] = [];
    for await (const event of foundry.stream("architect", { prompt: "design" })) {
      events.push(event);
    }

    expect(events[0].type).toBe("run.started");
    expect(events.filter((e) => e.type === "text.delta")).toHaveLength(2);
    const last = events.at(-1);
    expect(last?.type).toBe("run.completed");
  });

  it("run() resolves to the final result with joined output", async () => {
    const agents = [defineAgent({ id: "architect", description: "d", system: "s" })];
    const { host } = fakeHost();
    const foundry = await createFoundry({ modelPolicy: policy, agents }, { __host: host } as never);

    const result = await foundry.run("architect", { prompt: "design" });
    expect(result.status).toBe("completed");
    expect(result.output).toBe("hi there");
    expect(result.sessionID).toBe("ses_1");
  });

  it("throws UNKNOWN_AGENT for an unknown id", async () => {
    const { host } = fakeHost();
    const foundry = await createFoundry({ modelPolicy: policy }, { __host: host } as never);
    await expect(foundry.run("nope", { prompt: "x" })).rejects.toThrowError(/nope/);
  });
});
