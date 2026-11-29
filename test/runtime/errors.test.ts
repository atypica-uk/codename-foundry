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
