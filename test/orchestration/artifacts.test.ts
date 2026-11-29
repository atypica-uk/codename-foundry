import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseArtifact } from "../../src/orchestration/artifacts";

describe("parseArtifact", () => {
  it("passes through the string when no schema is set", () => {
    expect(parseArtifact({ name: "a" }, "hello")).toEqual({ ok: true, value: "hello" });
  });

  it("parses and validates JSON when a schema is set", () => {
    const spec = { name: "plan", schema: z.object({ title: z.string() }) };
    expect(parseArtifact(spec, '{"title":"x"}')).toEqual({ ok: true, value: { title: "x" } });
  });

  it("fails on invalid JSON", () => {
    const spec = { name: "plan", schema: z.object({ title: z.string() }) };
    const result = parseArtifact(spec, "not json");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("is not valid JSON");
  });

  it("fails on schema mismatch", () => {
    const spec = { name: "plan", schema: z.object({ title: z.string() }) };
    const result = parseArtifact(spec, '{"title":1}');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("failed schema validation");
  });
});
