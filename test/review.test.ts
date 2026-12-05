import { describe, expect, it } from "vitest";
import { isCleanVerdict, reviewSchema } from "../examples/review";

describe("reviewSchema", () => {
  it("accepts a clean verdict and defaults findings to a fresh array", () => {
    const a = reviewSchema.parse({ verdict: "clean", summary: "ok" });
    const b = reviewSchema.parse({ verdict: "clean", summary: "ok" });
    expect(a).toEqual({ verdict: "clean", summary: "ok", findings: [] });
    expect(a.findings).not.toBe(b.findings);
  });

  it("accepts a changes_requested verdict with findings", () => {
    expect(
      reviewSchema.parse({ verdict: "changes_requested", summary: "no", findings: ["fix it"] }),
    ).toEqual({ verdict: "changes_requested", summary: "no", findings: ["fix it"] });
  });

  it("rejects unknown verdicts and missing summaries", () => {
    expect(reviewSchema.safeParse({ verdict: "cleanish", summary: "ok" }).success).toBe(false);
    expect(reviewSchema.safeParse({ verdict: "clean" }).success).toBe(false);
  });

  it("requires findings to match the verdict", () => {
    expect(
      reviewSchema.safeParse({ verdict: "changes_requested", summary: "no" }).success,
    ).toBe(false);
    expect(
      reviewSchema.safeParse({ verdict: "changes_requested", summary: "no", findings: [] }).success,
    ).toBe(false);
    expect(
      reviewSchema.safeParse({ verdict: "clean", summary: "ok", findings: ["unexpected"] }).success,
    ).toBe(false);
  });
});

describe("isCleanVerdict", () => {
  it("is true only for a valid clean verdict", () => {
    expect(isCleanVerdict({ verdict: "clean", summary: "ok", findings: [] })).toBe(true);
  });

  it("is false for changes_requested, text, malformed objects and old markers", () => {
    expect(isCleanVerdict({ verdict: "changes_requested", summary: "no", findings: [] })).toBe(false);
    expect(isCleanVerdict("STATUS: CLEAN")).toBe(false);
    expect(isCleanVerdict({ verdict: "clean" })).toBe(false);
    expect(isCleanVerdict(undefined)).toBe(false);
  });
});
