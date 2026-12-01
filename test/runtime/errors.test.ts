import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  FoundryError,
  fromZodError,
  isFoundryError,
  normalizeError,
} from "../../src/runtime/errors";

describe("FoundryError", () => {
  it("carries code, retryable default false, and name", () => {
    const err = new FoundryError({ code: "RUN_FAILED", message: "boom" });
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe("RUN_FAILED");
    expect(err.retryable).toBe(false);
    expect(err.name).toBe("FoundryError");
  });

  it("defaults kind to environment", () => {
    const err = new FoundryError({ code: "RUN_FAILED", message: "boom" });
    expect(err.kind).toBe("environment");
  });

  it("derives retryable from a retryable kind", () => {
    const err = new FoundryError({ code: "RUN_FAILED", message: "boom", kind: "retryable" });
    expect(err.kind).toBe("retryable");
    expect(err.retryable).toBe(true);
  });

  it("implies a retryable kind when retryable is true", () => {
    const err = new FoundryError({ code: "RUN_FAILED", message: "boom", retryable: true });
    expect(err.kind).toBe("retryable");
    expect(err.retryable).toBe(true);
  });

  it("keeps an explicit retryable false with a retryable kind", () => {
    const err = new FoundryError({
      code: "RUN_FAILED",
      message: "boom",
      kind: "retryable",
      retryable: false,
    });
    expect(err.kind).toBe("retryable");
    expect(err.retryable).toBe(false);
  });

  it("keeps a non-retryable kind with retryable false", () => {
    const err = new FoundryError({
      code: "MODEL_UNAVAILABLE",
      message: "no model",
      kind: "model_unavailable",
      retryable: false,
    });
    expect(err.kind).toBe("model_unavailable");
    expect(err.retryable).toBe(false);
  });

  it("isFoundryError narrows correctly", () => {
    expect(isFoundryError(new FoundryError({ code: "RUN_FAILED", message: "x" }))).toBe(true);
    expect(isFoundryError(new Error("x"))).toBe(false);
  });

  it("fromZodError maps issue paths and messages into details", () => {
    const schema = z.strictObject({ a: z.string() });
    const parsed = schema.safeParse({ a: 1 });
    if (parsed.success) throw new Error("expected failure");
    const err = fromZodError(parsed.error, "INVALID_DESCRIPTOR", "bad agent");
    expect(err.code).toBe("INVALID_DESCRIPTOR");
    expect(err.message).toBe("bad agent");
    const issues = (err.details as { issues: Array<{ path: string[]; message: string }> }).issues;
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toEqual(["a"]);
    expect(issues[0].message).toBeTypeOf("string");
  });

  it("fromZodError defaults the message when none is given", () => {
    const parsed = z.string().safeParse(1);
    if (parsed.success) throw new Error("expected failure");
    expect(fromZodError(parsed.error, "INVALID_DESCRIPTOR").message).toBe("Invalid input");
  });

  it("preserves retryable, details and cause options", () => {
    const cause = new Error("root");
    const err = new FoundryError({
      code: "RUN_FAILED",
      message: "boom",
      retryable: true,
      details: { issues: [] },
      cause,
    });
    expect(err.retryable).toBe(true);
    expect(err.details).toEqual({ issues: [] });
    expect(err.cause).toBe(cause);
  });

  it("normalizeError passes through FoundryError and wraps others", () => {
    const original = new FoundryError({ code: "RUN_FAILED", message: "keep" });
    expect(normalizeError(original, "RUN_FAILED")).toBe(original);

    const wrapped = normalizeError(new Error("raw"), "RUNTIME_BOOT_FAILED", "boot failed");
    expect(wrapped.code).toBe("RUNTIME_BOOT_FAILED");
    expect(wrapped.message).toBe("boot failed");
    expect(wrapped.cause).toBeInstanceOf(Error);
  });

  it("normalizeError handles non-Error values", () => {
    const wrapped = normalizeError("oops", "RUN_FAILED");
    expect(wrapped).toBeInstanceOf(FoundryError);
    expect(wrapped.message).toBe("oops");
  });
});
