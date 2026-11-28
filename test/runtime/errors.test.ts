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
    expect(isFoundryError(new FoundryError({ code: "ABORTED", message: "x" }))).toBe(true);
    expect(isFoundryError(new Error("x"))).toBe(false);
  });

  it("fromZodError maps issues into details", () => {
    const schema = z.strictObject({ a: z.string() });
    const parsed = schema.safeParse({ a: 1 });
    if (parsed.success) throw new Error("expected failure");
    const err = fromZodError(parsed.error, "INVALID_DESCRIPTOR", "bad agent");
    expect(err.code).toBe("INVALID_DESCRIPTOR");
    expect(err.message).toBe("bad agent");
    expect(Array.isArray((err.details as { issues: unknown[] }).issues)).toBe(true);
  });

  it("normalizeError passes through FoundryError and wraps others", () => {
    const original = new FoundryError({ code: "RUN_FAILED", message: "keep" });
    expect(normalizeError(original, "RUN_FAILED")).toBe(original);

    const wrapped = normalizeError(new Error("raw"), "RUNTIME_BOOT_FAILED", "boot failed");
    expect(wrapped.code).toBe("RUNTIME_BOOT_FAILED");
    expect(wrapped.message).toBe("boot failed");
    expect(wrapped.cause).toBeInstanceOf(Error);
  });
});
