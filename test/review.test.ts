import { describe, expect, it } from "vitest";
import { isCleanReview, isCleanVerdict, reviewSchema } from "../examples/review";

describe("isCleanReview", () => {
  it("accepts an exact final STATUS: CLEAN line", () => {
    expect(isCleanReview("Looks good.\nSTATUS: CLEAN")).toBe(true);
  });

  it("ignores the marker when the prompt is echoed before the verdict", () => {
    expect(
      isCleanReview("End your reply with a line: STATUS: CLEAN or STATUS: CHANGES_REQUESTED.\nCould not verify."),
    ).toBe(false);
  });

  it("treats CHANGES_REQUESTED as blocking even when the echo mentions CLEAN", () => {
    expect(
      isCleanReview("End with STATUS: CLEAN or STATUS: CHANGES_REQUESTED.\nSTATUS: CHANGES_REQUESTED"),
    ).toBe(false);
  });

  it("uses only the final line when an earlier line mentions clean", () => {
    expect(isCleanReview("The first pass looks clean.\nSTATUS: CHANGES_REQUESTED")).toBe(false);
  });

  it("accepts surrounding whitespace, case differences and trailing blank lines", () => {
    expect(isCleanReview("  status: clean  \n\n")).toBe(true);
  });

  it("fails closed for empty, missing or unparseable reviews", () => {
    expect(isCleanReview("")).toBe(false);
    expect(isCleanReview(undefined)).toBe(false);
    expect(isCleanReview(null)).toBe(false);
    expect(isCleanReview("STATUS: CLEANISH")).toBe(false);
    expect(isCleanReview("Everything is fine.")).toBe(false);
  });

  it("ignores markers embedded in prose on the final line", () => {
    expect(isCleanReview("The prompt says STATUS: CLEAN or STATUS: CHANGES_REQUESTED here.")).toBe(false);
  });

  it("accepts one layer of common decoration around an exact verdict", () => {
    expect(isCleanReview("**STATUS: CLEAN**")).toBe(true);
    expect(isCleanReview("`STATUS: CLEAN`")).toBe(true);
    expect(isCleanReview('"STATUS: CLEAN"')).toBe(true);
    expect(isCleanReview("STATUS: CLEAN.")).toBe(true);
    expect(isCleanReview("STATUS: CLEAN\r\n")).toBe(true);
  });

  it("accepts decoration combined with trailing punctuation", () => {
    expect(isCleanReview("**STATUS: CLEAN**.")).toBe(true);
    expect(isCleanReview("`STATUS: CLEAN`.")).toBe(true);
    expect(isCleanReview('"STATUS: CLEAN".')).toBe(true);
  });

  it("rejects a final code fence even after a clean verdict line", () => {
    expect(isCleanReview("STATUS: CLEAN\n```")).toBe(false);
  });

  it("accepts a whole-line quoted verdict (documented trade-off)", () => {
    expect(isCleanReview("The instruction says:\n\"STATUS: CLEAN\"")).toBe(true);
  });

  it("fails closed for whitespace-only reviews and non-string values", () => {
    expect(isCleanReview("   \n\n")).toBe(false);
    expect(isCleanReview({})).toBe(false);
    expect(isCleanReview(0)).toBe(false);
  });
});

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
