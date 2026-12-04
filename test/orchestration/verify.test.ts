import { describe, expect, it } from "vitest";
import {
  FindingVerdict,
  defaultVerifyPrompt,
  parseFindings,
  runVerifiers,
  verifierPrompt,
  type VerifyPromptContext,
} from "../../src/orchestration/verify";
import { defineAgent } from "../../src/descriptors/agent";
import type { Foundry } from "../../src/runtime/foundry";
import type { FoundryEvent, RunInput, RunUsage } from "../../src/runtime/events";
import { FoundryError } from "../../src/runtime/errors";
import type { WorkflowContext } from "../../src/orchestration/workflow";

function usageWith(
  inputTokens: number,
  outputTokens: number,
  extra: Partial<RunUsage> = {},
): RunUsage {
  const reasoningTokens = extra.reasoningTokens ?? 0;
  const cacheReadTokens = extra.cacheReadTokens ?? 0;
  const cacheWriteTokens = extra.cacheWriteTokens ?? 0;
  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens:
      inputTokens + outputTokens + reasoningTokens + cacheReadTokens + cacheWriteTokens,
    cost: 0,
    turns: 1,
    reported: true,
    ...extra,
  };
}

function completed(output: string, usage?: RunUsage): FoundryEvent[] {
  return [
    {
      type: "run.completed",
      result: {
        runID: "r",
        sessionID: "ses",
        output,
        status: "completed",
        ...(usage !== undefined ? { usage } : {}),
      },
    },
  ];
}

function aborted(usage?: RunUsage): FoundryEvent[] {
  return [
    {
      type: "run.completed",
      result: {
        runID: "r",
        sessionID: "ses",
        output: "partial",
        status: "aborted",
        ...(usage !== undefined ? { usage } : {}),
      },
    },
  ];
}

function failed(error: FoundryError, usage?: RunUsage): FoundryEvent[] {
  return [{ type: "run.failed", error, ...(usage !== undefined ? { usage } : {}) }];
}

function verdict(verdict: "confirmed" | "refuted", reason: string): string {
  return JSON.stringify({ verdict, reason });
}

interface FakeCall {
  agent: string;
  input: RunInput;
  ordinal: number;
}

type Handler = (call: FakeCall) => FoundryEvent[] | AsyncIterable<FoundryEvent>;

function fakeFoundry(handler: Handler) {
  const calls: FakeCall[] = [];
  let active = 0;
  let maxActive = 0;
  const foundry: Foundry = {
    mode: "embedded",
    agents: new Map([["verifier", defineAgent({ id: "verifier", description: "d", system: "s" })]]),
    run: async () => {
      throw new Error("not used");
    },
    runCommand: async () => {
      throw new Error("not used");
    },
    stream: (agent, input) => {
      const call: FakeCall = { agent: String(agent), input, ordinal: calls.length };
      calls.push(call);
      active += 1;
      maxActive = Math.max(maxActive, active);
      return (async function* () {
        try {
          const result = handler(call);
          if (Symbol.asyncIterator in result) {
            yield* result as AsyncIterable<FoundryEvent>;
          } else {
            for (const event of result) yield event;
          }
        } finally {
          active -= 1;
        }
      })();
    },
    close: async () => {},
  };
  return {
    foundry,
    calls,
    get maxActive() {
      return maxActive;
    },
  };
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((inner) => {
    resolve = inner;
  });
  return { promise, resolve };
}

function context(artifacts: Record<string, unknown> = {}): WorkflowContext {
  return { input: { prompt: "go" }, artifacts };
}

describe("parseFindings", () => {
  it("accepts a string array and preserves order and duplicates", () => {
    expect(parseFindings(["one", "two", "one"])).toEqual(["one", "two", "one"]);
  });

  it("accepts an object with a findings array", () => {
    expect(parseFindings({ findings: ["one", "two"] })).toEqual(["one", "two"]);
  });

  it("accepts empty arrays in both shapes", () => {
    expect(parseFindings([])).toEqual([]);
    expect(parseFindings({ findings: [] })).toEqual([]);
  });

  it("rejects malformed values", () => {
    for (const value of [
      undefined,
      null,
      42,
      "[]",
      '["one"]',
      {},
      { findings: "one" },
      { findings: [1] },
      { findings: [null] },
      ["one", 2],
    ]) {
      expect(() => parseFindings(value)).toThrowError(
        expect.objectContaining({ code: "ARTIFACT_VALIDATION_FAILED" }),
      );
    }
  });

  it("rejects blank findings but keeps surrounding whitespace in valid ones", () => {
    for (const value of [[""], ["   "], ["one", "\t"], { findings: ["\n"] }]) {
      expect(() => parseFindings(value)).toThrowError(
        expect.objectContaining({ code: "ARTIFACT_VALIDATION_FAILED" }),
      );
    }
    expect(parseFindings(["  padded  "])).toEqual(["  padded  "]);
  });
});

describe("FindingVerdict", () => {
  it("requires a known verdict and a non-blank reason", () => {
    expect(FindingVerdict.safeParse({ verdict: "confirmed", reason: "real" }).success).toBe(true);
    expect(FindingVerdict.safeParse({ verdict: "refuted", reason: "not real" }).success).toBe(true);
    for (const value of [
      {},
      { verdict: "confirmed" },
      { reason: "real" },
      { verdict: "maybe", reason: "real" },
      { verdict: "confirmed", reason: "" },
      { verdict: "confirmed", reason: "   " },
      { verdict: "confirmed", reason: 1 },
    ]) {
      expect(FindingVerdict.safeParse(value).success).toBe(false);
    }
  });

  it("trims the reason and strips extra keys", () => {
    const result = FindingVerdict.safeParse({
      verdict: "confirmed",
      reason: "  because  ",
      extra: "ignored",
    });
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ verdict: "confirmed", reason: "because" });
  });
});

describe("verifier prompts", () => {
  it("appends the fixed reply suffix exactly once", () => {
    const base = verifierPrompt("SCENARIO", "verify");
    const suffix = base.slice("SCENARIO".length);
    expect(suffix.length).toBeGreaterThan(0);
    expect(base.indexOf(suffix)).toBe("SCENARIO".length);

    const custom = `CUSTOM${suffix}`;
    expect(verifierPrompt(custom, "verify")).toBe(custom);
  });

  it("delimits a default finding as untrusted and ignores artifacts", () => {
    const ctx: VerifyPromptContext = {
      input: { prompt: "go" },
      artifacts: { code: "SECRET_ARTIFACT" },
      finding: "the bug",
      index: 3,
      mode: "verify",
    };
    const verify = defaultVerifyPrompt(ctx, "verify");
    expect(verify).toContain("the bug");
    expect(verify).not.toContain("SECRET_ARTIFACT");
    expect(verify.toLowerCase()).toContain("untrusted");
    expect(verify).toMatch(/<<<[\s\S]*the bug[\s\S]*>>>/);

    const refute = defaultVerifyPrompt({ ...ctx, mode: "refute" }, "refute");
    expect(refute).not.toBe(verify);
    expect(refute).toContain("the bug");
  });
});

describe("runVerifiers", () => {
  it("runs one verifier per finding with prompt, index and mode, and returns input-ordered results", async () => {
    const findings = ["first", "second", "third"];
    const { foundry, calls } = fakeFoundry((call) => {
      const index = call.ordinal;
      return completed(
        verdict(index === 1 ? "refuted" : "confirmed", `reason-${index}`),
        usageWith(10, 5),
      );
    });
    const events: Array<{ index: number; verdict: string }> = [];

    const outcome = await runVerifiers({
      foundry,
      agent: "verifier",
      findings,
      mode: "verify",
      context: context({ code: "CODE" }),
      scenario: (ctx) => `${ctx.index}|${ctx.finding}|${ctx.mode}|${String(ctx.artifacts.code)}`,
      directory: "/tmp/work",
      files: [{ uri: "file:///tmp/work/one.txt" }],
      capabilities: { tools: ["read"] },
      concurrency: 3,
      onFindingCompleted: (event) => events.push({ index: event.index, verdict: event.verdict }),
    });

    expect(calls).toHaveLength(3);
    const suffix = verifierPrompt("X", "verify").slice(1);
    for (const [index, call] of calls.entries()) {
      expect(call.input.prompt.startsWith(`${index}|${findings[index]}|verify|CODE`)).toBe(true);
      expect(call.input.prompt.split(suffix)).toHaveLength(2);
      expect(call.input.directory).toBe("/tmp/work");
      expect(call.input.files).toEqual([{ uri: "file:///tmp/work/one.txt" }]);
      expect(call.input.capabilities).toEqual({ tools: ["read"] });
    }
    expect(events).toHaveLength(3);
    expect(events.map((event) => event.index).sort()).toEqual([0, 1, 2]);

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result).toEqual({
      mode: "verify",
      results: [
        { finding: "first", verdict: "confirmed", reason: "reason-0" },
        { finding: "second", verdict: "refuted", reason: "reason-1" },
        { finding: "third", verdict: "confirmed", reason: "reason-2" },
      ],
      confirmed: ["first", "third"],
      refuted: ["second"],
    });
    expect(outcome.usage.totalTokens).toBe(45);
    expect(outcome.usage.turns).toBe(3);
  });

  it("bounds concurrency and reports finding events in completion order", async () => {
    const findings = ["a", "b", "c"];
    const starts = [deferred(), deferred(), deferred()];
    const gates = [deferred(), deferred(), deferred()];
    const completions = [deferred(), deferred(), deferred()];
    const fake = fakeFoundry((call) => {
      const index = call.ordinal;
      return (async function* () {
        starts[index]!.resolve();
        await gates[index]!.promise;
        yield completed(verdict("confirmed", `reason-${index}`), usageWith(1, 0))[0]!;
      })();
    });

    let events: number[] = [];
    const running = runVerifiers({
      foundry: fake.foundry,
      agent: "verifier",
      findings,
      mode: "verify",
      context: context(),
      scenario: (ctx) => ctx.finding,
      concurrency: 2,
      onFindingCompleted: (event) => {
        events.push(event.index);
        completions[event.index]!.resolve();
      },
    });

    await starts[0]!.promise;
    await starts[1]!.promise;
    expect(fake.calls).toHaveLength(2);
    expect(fake.maxActive).toBe(2);

    gates[1]!.resolve();
    await completions[1]!.promise;
    gates[0]!.resolve();
    await completions[0]!.promise;
    gates[2]!.resolve();
    const outcome = await running;

    expect(fake.maxActive).toBe(2);
    expect(events).toEqual([1, 0, 2]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.results.map((entry) => entry.finding)).toEqual(["a", "b", "c"]);
    expect(outcome.result.confirmed).toEqual(["a", "b", "c"]);
  });

  it("accepts a fenced verdict with extra keys and runs duplicate findings independently", async () => {
    const { foundry, calls } = fakeFoundry(() =>
      completed(
        '```json\n{"verdict":"confirmed","reason":"  real  ","confidence":0.9}\n```',
        usageWith(1, 0),
      ),
    );

    const outcome = await runVerifiers({
      foundry,
      agent: "verifier",
      findings: ["dup", "dup"],
      mode: "verify",
      context: context(),
      scenario: (ctx) => ctx.finding,
      concurrency: 2,
    });

    expect(calls).toHaveLength(2);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.results).toEqual([
      { finding: "dup", verdict: "confirmed", reason: "real" },
      { finding: "dup", verdict: "confirmed", reason: "real" },
    ]);
    expect(outcome.result.confirmed).toEqual(["dup", "dup"]);
  });

  it("recomputes each run budget from pool spend", async () => {
    const findings = ["a", "b", "c", "d", "e"];
    const { foundry, calls } = fakeFoundry(() =>
      completed(verdict("confirmed", "real"), usageWith(10, 0)),
    );

    const outcome = await runVerifiers({
      foundry,
      agent: "verifier",
      findings,
      mode: "verify",
      context: context(),
      scenario: (ctx) => ctx.finding,
      workflowRemaining: { maxTokens: 100 },
      budget: { maxTokens: 75 },
      concurrency: 1,
    });

    expect(outcome.ok).toBe(true);
    expect(calls.map((call) => call.input.budget)).toEqual([
      { maxTokens: 75 },
      { maxTokens: 75 },
      { maxTokens: 75 },
      { maxTokens: 70 },
      { maxTokens: 60 },
    ]);
  });

  it("adds usage from completed runs and preserves a run failure's code, kind, retryable and details", async () => {
    const findings = ["ok", "budget"];
    const { foundry } = fakeFoundry((call) => {
      if (call.ordinal === 0) {
        return completed(verdict("confirmed", "real"), usageWith(3, 0));
      }
      return failed(
        new FoundryError({
          code: "BUDGET_EXCEEDED",
          kind: "environment",
          retryable: false,
          message: "over budget",
          details: { dimension: "maxTokens", limit: 5 },
        }),
        usageWith(0, 5),
      );
    });

    const outcome = await runVerifiers({
      foundry,
      agent: "verifier",
      findings,
      mode: "verify",
      context: context(),
      scenario: (ctx) => ctx.finding,
      concurrency: 1,
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    if (outcome.aborted) throw new Error("unexpected abort");
    expect(outcome.error.code).toBe("BUDGET_EXCEEDED");
    expect(outcome.error.kind).toBe("environment");
    expect(outcome.error.retryable).toBe(false);
    expect(outcome.error.details).toMatchObject({ dimension: "maxTokens", limit: 5, index: 1 });
    expect(outcome.usage.totalTokens).toBe(8);
  });

  it("preserves an arbitrary run error code", async () => {
    const { foundry } = fakeFoundry(() =>
      failed(new FoundryError({ code: "MODEL_UNAVAILABLE", message: "no model" })),
    );

    const outcome = await runVerifiers({
      foundry,
      agent: "verifier",
      findings: ["a"],
      mode: "verify",
      context: context(),
      scenario: (ctx) => ctx.finding,
      concurrency: 1,
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok || outcome.aborted) return;
    expect(outcome.error.code).toBe("MODEL_UNAVAILABLE");
  });

  it("fails VERIFY_FAILED for an invalid verdict and keeps that run's usage", async () => {
    const { foundry } = fakeFoundry(() =>
      completed(JSON.stringify({ verdict: "maybe", reason: "x" }), usageWith(2, 3)),
    );

    const outcome = await runVerifiers({
      foundry,
      agent: "verifier",
      findings: ["a"],
      mode: "verify",
      context: context(),
      scenario: (ctx) => ctx.finding,
      concurrency: 1,
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok || outcome.aborted) return;
    expect(outcome.error.code).toBe("VERIFY_FAILED");
    expect(outcome.error.kind).toBe("environment");
    expect(outcome.error.retryable).toBe(false);
    expect(outcome.error.details).toMatchObject({ index: 0 });
    expect(outcome.usage.totalTokens).toBe(5);
  });

  it("fails VERIFY_FAILED for an unparseable verdict without leaking the output", async () => {
    const { foundry } = fakeFoundry(() => completed("SECRET-RAW-OUTPUT"));

    const outcome = await runVerifiers({
      foundry,
      agent: "verifier",
      findings: ["a"],
      mode: "verify",
      context: context(),
      scenario: (ctx) => ctx.finding,
      concurrency: 1,
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok || outcome.aborted) return;
    expect(outcome.error.code).toBe("VERIFY_FAILED");
    expect(JSON.stringify(outcome.error.details ?? {})).not.toContain("SECRET-RAW-OUTPUT");
    expect(outcome.error.message).not.toContain("SECRET-RAW-OUTPUT");
  });

  it("fails VERIFY_FAILED when the completion sink throws and keeps the run usage", async () => {
    const { foundry } = fakeFoundry(() =>
      completed(verdict("confirmed", "real"), usageWith(4, 2)),
    );

    const outcome = await runVerifiers({
      foundry,
      agent: "verifier",
      findings: ["a"],
      mode: "verify",
      context: context(),
      scenario: (ctx) => ctx.finding,
      concurrency: 1,
      onFindingCompleted: () => {
        throw new Error("sink blew up");
      },
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok || outcome.aborted) return;
    expect(outcome.error.code).toBe("VERIFY_FAILED");
    expect(outcome.error.details).toMatchObject({ index: 0 });
    expect(outcome.usage.totalTokens).toBe(6);
  });

  it("aborts the pool on the first failure without reporting a second failure", async () => {
    const findings = ["first", "second"];
    const starts = [deferred(), deferred()];
    const failGate = deferred();
    const { foundry, calls } = fakeFoundry((call) => {
      const index = call.ordinal;
      return (async function* () {
        starts[index]!.resolve();
        if (index === 0) {
          await failGate.promise;
          yield failed(
            new FoundryError({ code: "BUDGET_EXCEEDED", message: "first" }),
            usageWith(5, 0),
          )[0]!;
          return;
        }
        await new Promise<void>((resolve) => {
          if (call.input.signal?.aborted) return resolve();
          call.input.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        yield failed(new FoundryError({ code: "RUN_FAILED", message: "second" }), usageWith(7, 0))[0]!;
      })();
    });

    const running = runVerifiers({
      foundry,
      agent: "verifier",
      findings,
      mode: "verify",
      context: context(),
      scenario: (ctx) => ctx.finding,
      concurrency: 2,
    });

    await starts[0]!.promise;
    await starts[1]!.promise;
    failGate.resolve();
    const outcome = await running;

    expect(calls).toHaveLength(2);
    expect(outcome.ok).toBe(false);
    if (outcome.ok || outcome.aborted) return;
    expect(outcome.error.code).toBe("BUDGET_EXCEEDED");
    expect(outcome.usage.totalTokens).toBe(12);
  });

  it("returns aborted, not VERIFY_FAILED, on a caller abort and keeps in-flight usage", async () => {
    const controller = new AbortController();
    const started = deferred();
    const gate = deferred();
    const { foundry, calls } = fakeFoundry(() =>
      (async function* () {
        started.resolve();
        await gate.promise;
        yield aborted(usageWith(4, 0))[0]!;
      })(),
    );

    const running = runVerifiers({
      foundry,
      agent: "verifier",
      findings: ["a", "b"],
      mode: "verify",
      context: context(),
      scenario: (ctx) => ctx.finding,
      signal: controller.signal,
      concurrency: 1,
    });

    await started.promise;
    controller.abort();
    gate.resolve();
    const outcome = await running;

    expect(calls).toHaveLength(1);
    expect(outcome.ok).toBe(false);
    if (outcome.ok || !outcome.aborted) return;
    expect(outcome.aborted).toBe(true);
    expect(outcome.error).toBeUndefined();
    expect(outcome.usage.totalTokens).toBe(4);
  });

  it("returns aborted immediately when the caller signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { foundry, calls } = fakeFoundry(() => completed(verdict("confirmed", "real")));

    const outcome = await runVerifiers({
      foundry,
      agent: "verifier",
      findings: ["a"],
      mode: "verify",
      context: context(),
      scenario: (ctx) => ctx.finding,
      signal: controller.signal,
      concurrency: 1,
    });

    expect(calls).toHaveLength(0);
    expect(outcome.ok).toBe(false);
    if (outcome.ok || !outcome.aborted) return;
    expect(outcome.aborted).toBe(true);
  });

  it("returns an empty aggregate without running anything for empty findings", async () => {
    const { foundry, calls } = fakeFoundry(() => completed(verdict("confirmed", "real")));

    const outcome = await runVerifiers({
      foundry,
      agent: "verifier",
      findings: [],
      mode: "refute",
      context: context(),
      scenario: (ctx) => ctx.finding,
      concurrency: 4,
    });

    expect(calls).toHaveLength(0);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result).toEqual({
      mode: "refute",
      results: [],
      confirmed: [],
      refuted: [],
    });
    expect(outcome.usage.totalTokens).toBe(0);
  });

  it("rejects an invalid concurrency before running anything", async () => {
    for (const concurrency of [0, 17, 1.5, Number.NaN]) {
      const { foundry, calls } = fakeFoundry(() => completed(verdict("confirmed", "real")));
      const outcome = await runVerifiers({
        foundry,
        agent: "verifier",
        findings: ["a"],
        mode: "verify",
        context: context(),
        scenario: (ctx) => ctx.finding,
        concurrency,
      });
      expect(calls).toHaveLength(0);
      expect(outcome.ok).toBe(false);
      if (outcome.ok || outcome.aborted) continue;
      expect(outcome.error.code).toBe("INVALID_DESCRIPTOR");
    }
  });
});
