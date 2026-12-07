import { describe, expect, it } from "vitest";
import { FoundryError } from "../../src/runtime/errors";
import {
  DEFAULT_RETRY,
  classifyRunError,
  resolveRetryConfig,
  retryDelayMs,
} from "../../src/runtime/resilience";

describe("classifyRunError", () => {
  const cases: Array<{ name: string; input: unknown; kind: string; message: string }> = [
    {
      name: "Transport reason",
      input: Object.assign(new Error("boom"), { reason: "Transport" }),
      kind: "retryable",
      message: "boom",
    },
    {
      name: "MalformedResponse reason",
      input: Object.assign(new Error("bad"), { reason: "MalformedResponse" }),
      kind: "retryable",
      message: "bad",
    },
    {
      name: "plain 400",
      input: { type: "provider.invalid-request", message: "Upstream request failed", status: 400 },
      kind: "environment",
      message: "Upstream request failed",
    },
    {
      name: "400 naming a model",
      input: {
        type: "provider.invalid-request",
        message: "Upstream request failed: Model is unavailable.",
        status: 400,
      },
      kind: "model_unavailable",
      message: "Upstream request failed: Model is unavailable.",
    },
    {
      name: "provider.no-route naming a model",
      input: { type: "provider.no-route", message: "Model unavailable: nope/nope-404" },
      kind: "model_unavailable",
      message: "Model unavailable: nope/nope-404",
    },
    {
      name: "404 naming a model",
      input: { message: "model not found", status: 404 },
      kind: "model_unavailable",
      message: "model not found",
    },
    {
      name: "401 in detail beats timeout text",
      input: Object.assign(new Error("denied"), {
        reason: "UnexpectedStatus",
        detail: "401 unauthorized: request timed out",
      }),
      kind: "environment",
      message: "denied",
    },
    {
      name: "429",
      input: { type: "provider.invalid-request", message: "Upstream request failed", status: 429 },
      kind: "retryable",
      message: "Upstream request failed",
    },
    {
      name: "503",
      input: { type: "provider.error", message: "gateway", status: 503 },
      kind: "retryable",
      message: "gateway",
    },
    {
      name: "timeout text",
      input: new Error("request timed out"),
      kind: "retryable",
      message: "request timed out",
    },
    {
      name: "model not found with provider",
      input: new Error("model nope-404 not found for provider p"),
      kind: "model_unavailable",
      message: "model nope-404 not found for provider p",
    },
    {
      name: "unknown model",
      input: new Error("unknown model: foo"),
      kind: "model_unavailable",
      message: "unknown model: foo",
    },
    {
      name: "unknown error from provider",
      input: new Error("Unknown error from provider"),
      kind: "environment",
      message: "Unknown error from provider",
    },
    {
      name: "provider unavailable with retry text",
      input: new Error("provider unavailable, please retry later"),
      kind: "retryable",
      message: "provider unavailable, please retry later",
    },
    {
      name: "provider authentication key not found",
      input: new Error("Provider authentication failed: key not found"),
      kind: "environment",
      message: "Provider authentication failed: key not found",
    },
    {
      name: "tool not found naming model",
      input: new Error("tool not found: model"),
      kind: "environment",
      message: "tool not found: model",
    },
    {
      name: "401",
      input: { message: "denied", status: 401 },
      kind: "environment",
      message: "denied",
    },
    {
      name: "401 naming a model",
      input: { message: "denied: model not found", status: 401 },
      kind: "environment",
      message: "denied: model not found",
    },
    {
      name: "numeric 400 ignores 503 in body",
      input: { message: "bad request", status: 400, response: { body: "request id 503" } },
      kind: "environment",
      message: "bad request",
    },
    {
      name: "400 with timeout text",
      input: { message: "invalid request: timeout", status: 400 },
      kind: "environment",
      message: "invalid request: timeout",
    },
    {
      name: "AbortError",
      input: Object.assign(new Error("aborted"), { name: "AbortError" }),
      kind: "environment",
      message: "aborted",
    },
    {
      name: "unknown value",
      input: "weird",
      kind: "environment",
      message: "weird",
    },
  ];

  for (const testCase of cases) {
    it(`classifies ${testCase.name} as ${testCase.kind}`, () => {
      const result = classifyRunError(testCase.input);
      expect(result).toBeInstanceOf(FoundryError);
      expect(result.kind).toBe(testCase.kind);
      expect(result.message).toBe(testCase.message);
      expect(result.cause).toBe(testCase.input);
    });
  }

  it("uses MODEL_UNAVAILABLE only for model_unavailable", () => {
    expect(classifyRunError({ message: "model not found" }).code).toBe("MODEL_UNAVAILABLE");
    expect(classifyRunError({ message: "boom", status: 500 }).code).toBe("RUN_FAILED");
    expect(classifyRunError("weird").code).toBe("RUN_FAILED");
  });

  it("classifies the proxy missing-credential 400 as model_unavailable", () => {
    const result = classifyRunError({
      status: 400,
      response: { body: JSON.stringify({ error: "model credential unavailable" }) },
    });
    expect(result.code).toBe("MODEL_UNAVAILABLE");
    expect(result.kind).toBe("model_unavailable");
  });

  it("returns an existing FoundryError unchanged", () => {
    const original = new FoundryError({ code: "RUN_FAILED", message: "keep", kind: "retryable" });
    expect(classifyRunError(original)).toBe(original);
  });

  it("reads the cause chain", () => {
    const inner = Object.assign(new Error("inner"), { reason: "Transport" });
    const outer = Object.assign(new Error("outer"), { cause: inner });
    const result = classifyRunError(outer);
    expect(result.kind).toBe("retryable");
    expect(result.message).toBe("outer");
    expect(result.cause).toBe(outer);
  });

  it("matches missing-model phrases in either word order", () => {
    expect(classifyRunError(new Error("no such model: bar")).kind).toBe("model_unavailable");
    expect(classifyRunError(new Error("model unavailable")).kind).toBe("model_unavailable");
    expect(classifyRunError(new Error("unknown model")).kind).toBe("model_unavailable");
    expect(classifyRunError(new Error("no route available for model bar")).kind).toBe(
      "model_unavailable",
    );
  });
});

describe("retry config", () => {
  it("has frozen defaults", () => {
    expect(DEFAULT_RETRY).toEqual({ attempts: 3, baseDelayMs: 250, maxDelayMs: 5000 });
    expect(Object.isFrozen(DEFAULT_RETRY)).toBe(true);
  });

  it("resolves defaults and overrides into a fresh object", () => {
    expect(resolveRetryConfig()).toEqual({ attempts: 3, baseDelayMs: 250, maxDelayMs: 5000 });
    expect(resolveRetryConfig({ attempts: 2, baseDelayMs: 10 })).toEqual({
      attempts: 2,
      baseDelayMs: 10,
      maxDelayMs: 5000,
    });

    const config = resolveRetryConfig();
    expect(config).not.toBe(DEFAULT_RETRY);
    config.attempts = 9;
    expect(DEFAULT_RETRY.attempts).toBe(3);
  });

  it("rejects invalid values", () => {
    expect(() => resolveRetryConfig({ attempts: 0 })).toThrowError(/Invalid retry config/);
    expect(() => resolveRetryConfig({ baseDelayMs: -1 })).toThrowError(/Invalid retry config/);
    expect(() => resolveRetryConfig({ maxDelayMs: -1 })).toThrowError(/Invalid retry config/);
    expect(() => resolveRetryConfig({ attempts: 1.5 })).toThrowError(/Invalid retry config/);
  });

  it("reports INVALID_DESCRIPTOR for invalid values", () => {
    try {
      resolveRetryConfig({ attempts: 0 });
    } catch (error) {
      expect(error).toBeInstanceOf(FoundryError);
      expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("computes exponential delay capped by maxDelayMs", () => {
    const config = { attempts: 3, baseDelayMs: 100, maxDelayMs: 250 };
    expect(retryDelayMs(config, 1)).toBe(100);
    expect(retryDelayMs(config, 2)).toBe(200);
    expect(retryDelayMs(config, 3)).toBe(250);
    expect(retryDelayMs(config, 4)).toBe(250);
  });
});
