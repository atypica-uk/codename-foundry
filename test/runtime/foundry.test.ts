import { afterEach, describe, expect, it, vi } from "vitest";
import { createFoundry } from "../../src/runtime/foundry";
import { defineAgent } from "../../src/descriptors/agent";
import type { FoundryConfig } from "../../src/config/config";
import type { FoundryEvent } from "../../src/runtime/events";

const policy = {
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "big" },
  },
  defaultTier: "balanced" as const,
};

const agents = [defineAgent({ id: "architect", description: "d", system: "s" })];

const defaultModels = [
  { providerID: "ollama", modelID: "llama3.2" },
  { providerID: "anthropic", modelID: "claude-sonnet-4" },
  { providerID: "openrouter", modelID: "big" },
];

interface FakeStep {
  event: Record<string, unknown>;
  afterMs?: number;
}

interface FakeHostOptions {
  sessionID?: string;
  raw?: Array<Record<string, unknown>>;
  script?: FakeStep[];
  waitAfter?: number | "end" | "never";
  neverEnd?: boolean;
  calls?: string[];
  models?: Array<{ providerID: string; modelID: string }> | Error;
}

function fakeHost(override: FakeHostOptions = {}) {
  const sessionID = override.sessionID ?? "ses_1";
  const calls = override.calls ?? [];
  const script: FakeStep[] =
    override.script ??
    (
      override.raw ?? [
        { type: "session.text.delta", data: { sessionID, delta: "hi" } },
        { type: "session.text.delta", data: { sessionID, delta: " there" } },
      ]
    ).map((event) => ({ event }));
  const waitMode = override.waitAfter ?? "end";
  const modelList = override.models ?? defaultModels;

  let resolveStreamEnded: () => void = () => {};
  const streamEnded = new Promise<void>((resolve) => {
    resolveStreamEnded = resolve;
  });

  const host = {
    sessions: {
      create: async () => {
        calls.push("create");
        return { id: sessionID };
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
        if (waitMode === "end") return streamEnded;
        if (waitMode === "never") return new Promise<never>(() => {});
        await new Promise<void>((resolve) => setTimeout(resolve, waitMode));
      },
    },
    models: {
      list: async () => {
        calls.push("models");
        if (modelList instanceof Error) throw modelList;
        return modelList;
      },
    },
    events: {
      subscribe: () => {
        calls.push("subscribe");
        return {
          async *[Symbol.asyncIterator]() {
            for (const step of script) {
              if (step.afterMs !== undefined) {
                await new Promise<void>((resolve) => setTimeout(resolve, step.afterMs));
              }
              yield step.event;
            }
            if (override.neverEnd) {
              await new Promise<void>(() => {});
            }
            resolveStreamEnded();
          },
        };
      },
    },
    async close() {},
  };

  return { host, calls };
}

async function makeFoundry(host: unknown, config: Partial<FoundryConfig> = {}) {
  return createFoundry({ modelPolicy: policy, agents, ...config }, { __host: host } as never);
}

async function collect(iterable: AsyncIterable<FoundryEvent>): Promise<FoundryEvent[]> {
  const events: FoundryEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

function executionEvent(type: string, data: Record<string, unknown>): Record<string, unknown> {
  return { type: `session.execution.${type}`, data: { sessionID: "ses_1", ...data } };
}

function startedEvent(): Record<string, unknown> {
  return executionEvent("started", {});
}

function succeededEvent(): Record<string, unknown> {
  return executionEvent("succeeded", {});
}

function interruptedEvent(reason: string): Record<string, unknown> {
  return executionEvent("interrupted", { reason });
}

function failedEvent(): Record<string, unknown> {
  return executionEvent("failed", {
    error: { type: "provider.no-route", message: "Model unavailable: nope/nope-404" },
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createFoundry (embedded via injected host)", () => {
  it("builds an agent catalog keyed by id", async () => {
    const { host } = fakeHost();
    const foundry = await makeFoundry(host);
    expect([...foundry.agents.keys()]).toEqual(["architect"]);
  });

  it("streams text deltas then a completed result", async () => {
    const { host } = fakeHost();
    const foundry = await makeFoundry(host);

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
    const { host } = fakeHost();
    const foundry = await makeFoundry(host);

    const result = await foundry.run("architect", { prompt: "design" });
    expect(result.status).toBe("completed");
    expect(result.output).toBe("hi there");
    expect(result.sessionID).toBe("ses_1");
  });

  it("throws UNKNOWN_AGENT for an unknown id", async () => {
    const { host } = fakeHost();
    const foundry = await makeFoundry(host);
    await expect(foundry.run("nope", { prompt: "x" })).rejects.toThrowError(/nope/);
  });

  it("ignores events from other sessions", async () => {
    const { host } = fakeHost({
      sessionID: "ses_1",
      raw: [
        { type: "session.text.delta", data: { sessionID: "other", delta: "nope" } },
        { type: "session.text.delta", data: { sessionID: "ses_1", delta: "yes" } },
      ],
    });
    const foundry = await makeFoundry(host);

    const result = await foundry.run("architect", { prompt: "x" });
    expect(result.output).toBe("yes");
  });

  it("completes when session.wait resolves even if the event stream never ends", async () => {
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
    const foundry = await makeFoundry(host);

    const result = await foundry.run("architect", { prompt: "loop" });
    expect(result.status).toBe("completed");
    expect(yielded).toBeGreaterThanOrEqual(3);
  });

  it("reports aborted status when the signal aborts mid-run", async () => {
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
    const foundry = await makeFoundry(host);

    const result = await foundry.run("architect", { prompt: "x", signal: controller.signal });
    expect(result.status).toBe("aborted");
  });

  it("forwards input files to the prompt", async () => {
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
    const foundry = await makeFoundry(host);

    await foundry.run("architect", { prompt: "x", files: [{ uri: "file:///a.md" }] });
    expect(seenFiles).toEqual([{ uri: "file:///a.md" }]);
  });

  describe("execution events", () => {
    it("fails with a classified error from an execution.failed event", async () => {
      const { host } = fakeHost({ script: [{ event: failedEvent() }] });
      const foundry = await makeFoundry(host);

      const events = await collect(foundry.stream("architect", { prompt: "x" }));
      expect(events.some((event) => event.type === "run.completed")).toBe(false);
      const terminal = events.at(-1);
      expect(terminal?.type).toBe("run.failed");
      if (terminal?.type !== "run.failed") throw new Error("expected run.failed");
      expect(terminal.error.code).toBe("MODEL_UNAVAILABLE");
      expect(terminal.error.message).toBe("Model unavailable: nope/nope-404");
    });

    it("run() rejects with the classified execution failure", async () => {
      const { host } = fakeHost({ script: [{ event: failedEvent() }] });
      const foundry = await makeFoundry(host);

      await expect(foundry.run("architect", { prompt: "x" })).rejects.toMatchObject({
        code: "MODEL_UNAVAILABLE",
        message: "Model unavailable: nope/nope-404",
      });
    });

    it("completes on session.execution.succeeded", async () => {
      const { host } = fakeHost({
        script: [{ event: succeededEvent() }],
        waitAfter: 0,
        neverEnd: true,
      });
      const foundry = await makeFoundry(host);

      const result = await foundry.run("architect", { prompt: "x" });
      expect(result.status).toBe("completed");
    });

    it("reports aborted status for session.execution.interrupted", async () => {
      const { host } = fakeHost({
        script: [{ event: interruptedEvent("user") }],
        waitAfter: 0,
        neverEnd: true,
      });
      const foundry = await makeFoundry(host);

      const result = await foundry.run("architect", { prompt: "x" });
      expect(result.status).toBe("aborted");
    });

    it("captures a failure event that arrives after wait resolves", async () => {
      const { host } = fakeHost({
        script: [{ event: failedEvent(), afterMs: 20 }],
        waitAfter: 0,
        neverEnd: true,
      });
      const foundry = await makeFoundry(host);

      await expect(foundry.run("architect", { prompt: "x" })).rejects.toMatchObject({
        code: "MODEL_UNAVAILABLE",
        message: "Model unavailable: nope/nope-404",
      });
    });

    it("subscribes before prompting", async () => {
      const calls: string[] = [];
      const { host } = fakeHost({ calls });
      const foundry = await makeFoundry(host);

      await foundry.run("architect", { prompt: "x" });
      expect(calls).toContain("subscribe");
      expect(calls.indexOf("subscribe")).toBeLessThan(calls.indexOf("prompt"));
    });

    it("completes a legacy host with no execution events", async () => {
      const { host } = fakeHost({
        raw: [{ type: "session.text.delta", data: { sessionID: "ses_1", delta: "ok" } }],
        waitAfter: 0,
      });
      const foundry = await makeFoundry(host);

      const result = await foundry.run("architect", { prompt: "x" });
      expect(result.status).toBe("completed");
      expect(result.output).toBe("ok");
    });

    it("fails closed when execution starts and the stream ends without a terminal event", async () => {
      const { host } = fakeHost({ script: [{ event: startedEvent() }] });
      const foundry = await makeFoundry(host);

      await expect(foundry.run("architect", { prompt: "x" })).rejects.toMatchObject({
        code: "RUN_FAILED",
        message: "runtime ended without a terminal execution event",
      });
    });

    it("reports aborted when the signal is aborted and the stream ends without a terminal event", async () => {
      const controller = new AbortController();
      controller.abort();
      const { host } = fakeHost({ raw: [], waitAfter: "never" });
      const foundry = await makeFoundry(host);

      const result = await foundry.run("architect", {
        prompt: "x",
        signal: controller.signal,
      });
      expect(result.status).toBe("aborted");
    });

    it("streams text deltas before an execution failure", async () => {
      const { host } = fakeHost({
        script: [
          {
            event: { type: "session.text.delta", data: { sessionID: "ses_1", delta: "partial" } },
          },
          { event: failedEvent() },
        ],
      });
      const foundry = await makeFoundry(host);

      const events = await collect(foundry.stream("architect", { prompt: "x" }));
      expect(events.map((event) => event.type)).toEqual([
        "run.started",
        "text.delta",
        "run.failed",
      ]);
    });

    it("starts reading before prompt so an early execution failure is not dropped", async () => {
      const queue: Array<Record<string, unknown>> = [];
      let active = false;
      let dropped = 0;
      let ended = false;
      let notify: (() => void) | undefined;

      const host = {
        sessions: {
          create: async () => ({ id: "ses_1" }),
          prompt: async () => {
            if (!active) dropped += 1;
            else queue.push(failedEvent());
            ended = true;
            notify?.();
          },
          switchAgent: async () => {},
          switchModel: async () => {},
          wait: () => new Promise<never>(() => {}),
        },
        events: {
          subscribe: () => ({
            [Symbol.asyncIterator]() {
              return this;
            },
            next(): Promise<IteratorResult<Record<string, unknown>>> {
              active = true;
              const queued = queue.shift();
              if (queued) return Promise.resolve({ done: false, value: queued });
              if (ended) return Promise.resolve({ done: true, value: undefined });
              return new Promise((resolve) => {
                notify = () => {
                  const event = queue.shift();
                  if (event) resolve({ done: false, value: event });
                  else resolve({ done: true, value: undefined });
                };
              });
            },
          }),
        },
        async close() {},
      };

      const foundry = await makeFoundry(host);
      await expect(foundry.run("architect", { prompt: "x" })).rejects.toMatchObject({
        code: "MODEL_UNAVAILABLE",
      });
      expect(dropped).toBe(0);
    });

    it("fails with a fallback message when execution.failed has no error", async () => {
      const { host } = fakeHost({
        script: [
          { event: { type: "session.execution.failed", data: { sessionID: "ses_1" } } },
        ],
      });
      const foundry = await makeFoundry(host);

      await expect(foundry.run("architect", { prompt: "x" })).rejects.toMatchObject({
        code: "RUN_FAILED",
        message: "Execution failed",
      });
    });

    it("ignores an execution.failed event from another session", async () => {
      const { host } = fakeHost({
        script: [
          {
            event: {
              type: "session.execution.failed",
              data: {
                sessionID: "other",
                error: { message: "Model unavailable: nope/nope-404" },
              },
            },
          },
        ],
        waitAfter: 0,
      });
      const foundry = await makeFoundry(host);

      const result = await foundry.run("architect", { prompt: "x" });
      expect(result.status).toBe("completed");
    });
  });

  describe("execution deadlines", () => {
    it("completes via the final deadline when the stream goes silent after wait", async () => {
      vi.useFakeTimers();
      const { host } = fakeHost({ raw: [], waitAfter: 0, neverEnd: true });
      const foundry = await makeFoundry(host);

      let settled = false;
      const running = foundry.run("architect", { prompt: "x" }).then((result) => {
        settled = true;
        return result;
      });
      await vi.advanceTimersByTimeAsync(250);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(5000);

      const result = await running;
      expect(result.status).toBe("completed");
    });

    it("re-arms the final deadline while events keep arriving", async () => {
      vi.useFakeTimers();
      const { host } = fakeHost({
        script: [
          { event: startedEvent(), afterMs: 2500 },
          { event: succeededEvent(), afterMs: 3500 },
        ],
        waitAfter: 0,
        neverEnd: true,
      });
      const foundry = await makeFoundry(host);

      const running = foundry.run("architect", { prompt: "x" });
      await vi.advanceTimersByTimeAsync(2500);
      await vi.advanceTimersByTimeAsync(3500);

      const result = await running;
      expect(result.status).toBe("completed");
    });

    it("aborts a silent non-ending stream when wait never settles", async () => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const { host } = fakeHost({ raw: [], waitAfter: "never", neverEnd: true });
      const foundry = await makeFoundry(host);

      const running = foundry.run("architect", { prompt: "x", signal: controller.signal });
      await vi.advanceTimersByTimeAsync(10);
      controller.abort();
      await vi.advanceTimersByTimeAsync(0);

      const result = await running;
      expect(result.status).toBe("aborted");
    });

    it("prefers an execution terminal event over the legacy recency rule", async () => {
      vi.useFakeTimers();
      const { host } = fakeHost({
        script: [
          { event: startedEvent(), afterMs: 100 },
          { event: failedEvent(), afterMs: 200 },
        ],
        waitAfter: 0,
        neverEnd: true,
      });
      const foundry = await makeFoundry(host);

      const running = expect(foundry.run("architect", { prompt: "x" })).rejects.toMatchObject({
        code: "MODEL_UNAVAILABLE",
        message: "Model unavailable: nope/nope-404",
      });
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(150);
      await vi.advanceTimersByTimeAsync(50);

      await running;
    });

    it("captures an execution.failed event after the hint deadline without a started event", async () => {
      vi.useFakeTimers();
      const { host } = fakeHost({
        script: [{ event: failedEvent(), afterMs: 300 }],
        waitAfter: 0,
        neverEnd: true,
      });
      const foundry = await makeFoundry(host);

      const running = expect(foundry.run("architect", { prompt: "x" })).rejects.toMatchObject({
        code: "MODEL_UNAVAILABLE",
      });
      await vi.advanceTimersByTimeAsync(250);
      await vi.advanceTimersByTimeAsync(50);
      await running;
    });

    it("captures a terminal event after wait when execution.started arrived before wait", async () => {
      vi.useFakeTimers();
      const { host } = fakeHost({
        script: [
          { event: startedEvent(), afterMs: 0 },
          { event: succeededEvent(), afterMs: 400 },
        ],
        waitAfter: 100,
        neverEnd: true,
      });
      const foundry = await makeFoundry(host);

      const running = foundry.run("architect", { prompt: "x" });
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(250);
      await vi.advanceTimersByTimeAsync(50);

      const result = await running;
      expect(result.status).toBe("completed");
    });

    it("fails after the final deadline when execution started and no terminal event arrives", async () => {
      vi.useFakeTimers();
      const { host } = fakeHost({
        script: [{ event: startedEvent(), afterMs: 0 }],
        waitAfter: 0,
        neverEnd: true,
      });
      const foundry = await makeFoundry(host);

      const running = expect(foundry.run("architect", { prompt: "x" })).rejects.toMatchObject({
        code: "RUN_FAILED",
        message: "runtime ended without a terminal execution event",
      });
      await vi.advanceTimersByTimeAsync(250);
      await vi.advanceTimersByTimeAsync(5000);
      await running;
    });
  });

  describe("model validation", () => {
    const modelCalls = (calls: string[]) => calls.filter((call) => call === "models").length;

    it("checks every tier and fails naming a missing model", async () => {
      const { host } = fakeHost({
        models: defaultModels.filter((model) => model.modelID !== "llama3.2"),
      });
      const foundry = await makeFoundry(host);

      const events = await collect(foundry.stream("architect", { prompt: "x" }));
      expect(events.map((event) => event.type)).toEqual(["run.failed"]);
      const terminal = events[0];
      if (terminal?.type !== "run.failed") throw new Error("expected run.failed");
      expect(terminal.error.code).toBe("MODEL_UNAVAILABLE");
      expect(terminal.error.kind).toBe("environment");
      expect(terminal.error.message).toContain("ollama/llama3.2");
      expect(terminal.error.details).toEqual({ missing: ["ollama/llama3.2"] });
    });

    it("checks an explicit agent override even when that agent is not the one running", async () => {
      const catalog = [
        defineAgent({ id: "architect", description: "d", system: "s" }),
        defineAgent({
          id: "reviewer",
          description: "d",
          system: "s",
          model: { providerID: "openai", modelID: "gpt-404" },
        }),
      ];
      const { host } = fakeHost({ models: defaultModels });
      const foundry = await makeFoundry(host, { agents: catalog });

      const events = await collect(foundry.stream("architect", { prompt: "x" }));
      expect(events.map((event) => event.type)).toEqual(["run.failed"]);
      const terminal = events[0];
      if (terminal?.type !== "run.failed") throw new Error("expected run.failed");
      expect(terminal.error.code).toBe("MODEL_UNAVAILABLE");
      expect(terminal.error.details).toEqual({ missing: ["openai/gpt-404"] });
    });

    it("completes when every configured model is listed and caches per directory", async () => {
      const { host, calls } = fakeHost();
      const foundry = await makeFoundry(host);

      await foundry.run("architect", { prompt: "x", directory: "/tmp/foundry-cache" });
      await foundry.run("architect", { prompt: "x", directory: "/tmp/foundry-cache" });

      expect(modelCalls(calls)).toBe(1);
    });

    it("proceeds without caching when the list is empty", async () => {
      const { host, calls } = fakeHost({ models: [] });
      const foundry = await makeFoundry(host);

      const first = await foundry.run("architect", { prompt: "x" });
      const second = await foundry.run("architect", { prompt: "x" });

      expect(first.status).toBe("completed");
      expect(second.status).toBe("completed");
      expect(modelCalls(calls)).toBe(2);
    });

    it.each([
      ["throws", new Error("list failed")],
      ["aborts", Object.assign(new Error("aborted"), { name: "AbortError" })],
    ])("proceeds without caching when the list %s", async (_label, error) => {
      const { host, calls } = fakeHost({ models: error });
      const foundry = await makeFoundry(host);

      const first = await foundry.run("architect", { prompt: "x" });
      const second = await foundry.run("architect", { prompt: "x" });

      expect(first.status).toBe("completed");
      expect(second.status).toBe("completed");
      expect(modelCalls(calls)).toBe(2);
    });

    it("does not call models.list when validation is disabled", async () => {
      const { host, calls } = fakeHost();
      const foundry = await makeFoundry(host, { validateModels: false });

      await foundry.run("architect", { prompt: "x" });
      expect(calls).not.toContain("models");
    });

    it("skips validation when the caller supplies a session", async () => {
      const { host, calls } = fakeHost();
      const foundry = await makeFoundry(host);

      const result = await foundry.run("architect", {
        prompt: "x",
        sessionID: "ses_existing",
      });

      expect(result.sessionID).toBe("ses_existing");
      expect(calls).not.toContain("models");
    });

    it("fails before run.started without prompting or creating a session", async () => {
      const { host, calls } = fakeHost({
        models: defaultModels.filter((model) => model.modelID !== "big"),
      });
      const foundry = await makeFoundry(host);

      const events = await collect(foundry.stream("architect", { prompt: "x" }));

      expect(events.map((event) => event.type)).toEqual(["run.failed"]);
      expect(calls).not.toContain("create");
      expect(calls).not.toContain("prompt");
      expect(calls).not.toContain("subscribe");
    });

    it("lists every missing model without duplicates", async () => {
      const missingPolicy = {
        tiers: {
          fast: [
            { providerID: "ollama", modelID: "gone" },
            { providerID: "ollama", modelID: "gone" },
          ],
          balanced: { providerID: "ollama", modelID: "gone" },
          powerful: [{ providerID: "anthropic", modelID: "claude-sonnet-4" }],
        },
        defaultTier: "balanced" as const,
      };
      const catalog = [
        defineAgent({ id: "architect", description: "d", system: "s" }),
        defineAgent({
          id: "reviewer",
          description: "d",
          system: "s",
          model: { providerID: "openai", modelID: "nope" },
        }),
      ];
      const { host } = fakeHost({
        models: [{ providerID: "anthropic", modelID: "claude-sonnet-4" }],
      });
      const foundry = await createFoundry(
        { modelPolicy: missingPolicy, agents: catalog },
        { __host: host } as never,
      );

      const events = await collect(foundry.stream("architect", { prompt: "x" }));
      const terminal = events[0];
      if (terminal?.type !== "run.failed") throw new Error("expected run.failed");
      const details = terminal.error.details as { missing: string[] };
      expect(details.missing).toHaveLength(2);
      expect(new Set(details.missing)).toEqual(new Set(["ollama/gone", "openai/nope"]));
      expect(terminal.error.message).toContain("ollama/gone");
      expect(terminal.error.message).toContain("openai/nope");
    });
  });
});
