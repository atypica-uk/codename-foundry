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

function fakeHost(override: {
  sessionID?: string;
  raw?: Array<Record<string, unknown>>;
} = {}) {
  const sessionID = override.sessionID ?? "ses_1";
  const raw = override.raw ?? [
    { type: "session.text.delta", data: { sessionID: "ses_1", delta: "hi" } },
    { type: "session.text.delta", data: { sessionID: "ses_1", delta: " there" } },
  ];
  let closed = false;
  let resolveStreamEnded: () => void = () => {};
  const streamEnded = new Promise<void>((resolve) => {
    resolveStreamEnded = resolve;
  });
  const host = {
    sessions: {
      create: async () => ({ id: sessionID }),
      prompt: async () => {},
      switchAgent: async () => {},
      switchModel: async () => {},
      wait: async () => {
        await streamEnded;
      },
    },
    events: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          for (const event of raw) yield event;
          resolveStreamEnded();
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

  it("ignores events from other sessions", async () => {
    const agents = [defineAgent({ id: "architect", description: "d", system: "s" })];
    const { host } = fakeHost({
      sessionID: "ses_1",
      raw: [
        { type: "session.text.delta", data: { sessionID: "other", delta: "nope" } },
        { type: "session.text.delta", data: { sessionID: "ses_1", delta: "yes" } },
      ],
    });
    const foundry = await createFoundry({ modelPolicy: policy, agents }, { __host: host } as never);

    const result = await foundry.run("architect", { prompt: "x" });
    expect(result.output).toBe("yes");
  });

  it("completes when session.wait resolves even if the event stream never ends", async () => {
    const agents = [defineAgent({ id: "architect", description: "d", system: "s" })];
    let yielded = 0;
    const host = {
      sessions: {
        create: async () => ({ id: "ses_1" }),
        prompt: async () => {},
        switchAgent: async () => {},
        switchModel: async () => {},
        wait: async () => {
          while (yielded < 3) await new Promise((resolve) => setTimeout(resolve, 1));
        },
      },
      events: {
        subscribe: () => ({
          async *[Symbol.asyncIterator]() {
            for (;;) {
              yielded += 1;
              yield { type: "session.text.delta", data: { sessionID: "ses_1", delta: "x" } };
              await new Promise((resolve) => setImmediate(resolve));
            }
          },
        }),
      },
      async close() {},
    };
    const foundry = await createFoundry({ modelPolicy: policy, agents }, { __host: host } as never);

    const result = await foundry.run("architect", { prompt: "loop" });
    expect(result.status).toBe("completed");
    expect(yielded).toBeGreaterThanOrEqual(3);
  });

  it("reports aborted status when the signal aborts mid-run", async () => {
    const agents = [defineAgent({ id: "architect", description: "d", system: "s" })];
    const controller = new AbortController();
    const host = {
      sessions: {
        create: async () => ({ id: "ses_1" }),
        prompt: async () => {
          controller.abort();
        },
        switchAgent: async () => {},
        switchModel: async () => {},
        wait: () => new Promise<never>(() => {}),
      },
      events: {
        subscribe: (input?: { signal?: AbortSignal }) => ({
          async *[Symbol.asyncIterator]() {
            yield { type: "session.text.delta", data: { sessionID: "ses_1", delta: "partial" } };
            if (input?.signal?.aborted) return;
          },
        }),
      },
      async close() {},
    };
    const foundry = await createFoundry({ modelPolicy: policy, agents }, { __host: host } as never);

    const result = await foundry.run("architect", { prompt: "x", signal: controller.signal });
    expect(result.status).toBe("aborted");
  });

  it("forwards input files to the prompt", async () => {
    const agents = [defineAgent({ id: "architect", description: "d", system: "s" })];
    let seenFiles: unknown;
    const host = {
      sessions: {
        create: async () => ({ id: "ses_1" }),
        prompt: async (input: { files?: unknown }) => {
          seenFiles = input.files;
        },
        switchAgent: async () => {},
        switchModel: async () => {},
        wait: async () => {},
      },
      events: {
        subscribe: () => ({
          async *[Symbol.asyncIterator]() {
            yield { type: "session.text.delta", data: { sessionID: "ses_1", delta: "ok" } };
          },
        }),
      },
      async close() {},
    };
    const foundry = await createFoundry({ modelPolicy: policy, agents }, { __host: host } as never);

    await foundry.run("architect", { prompt: "x", files: [{ uri: "file:///a.md" }] });
    expect(seenFiles).toEqual([{ uri: "file:///a.md" }]);
  });
});
