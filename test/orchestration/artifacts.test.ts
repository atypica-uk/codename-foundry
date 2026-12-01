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

  it("parses a fenced block that is the whole output", () => {
    const spec = { name: "plan", schema: z.object({ title: z.string() }) };
    expect(parseArtifact(spec, '```json\n{"title":"x"}\n```')).toEqual({ ok: true, value: { title: "x" } });
  });

  it("parses a plain fenced block with surrounding whitespace and CRLF", () => {
    const spec = { name: "plan", schema: z.object({ title: z.string() }) };
    expect(parseArtifact(spec, '\r\n```\r\n{"title":"x"}\r\n```\r\n')).toEqual({
      ok: true,
      value: { title: "x" },
    });
  });

  it("rejects prose before the fenced block", () => {
    const spec = { name: "plan", schema: z.object({ title: z.string() }) };
    const result = parseArtifact(spec, 'Here is the plan:\n```json\n{"title":"x"}\n```');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("is not valid JSON");
  });

  it("rejects prose after the fenced block", () => {
    const spec = { name: "plan", schema: z.object({ title: z.string() }) };
    const result = parseArtifact(spec, '```json\n{"title":"x"}\n```\nDone.');
    expect(result.ok).toBe(false);
  });

  it("rejects raw JSON followed by a fenced block", () => {
    const spec = { name: "plan", schema: z.object({ title: z.string() }) };
    const result = parseArtifact(spec, '{"title":"a"}\n```json\n{"title":"b"}\n```');
    expect(result.ok).toBe(false);
  });

  it("rejects two fenced blocks", () => {
    const spec = { name: "plan", schema: z.object({ title: z.string() }) };
    const result = parseArtifact(spec, '```json\n{"title":"a"}\n```\n```json\n{"title":"b"}\n```');
    expect(result.ok).toBe(false);
  });

  it("reports the failing field on schema mismatch", () => {
    const spec = { name: "plan", schema: z.object({ title: z.string() }) };
    const result = parseArtifact(spec, '{"title":1}');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("title");
  });

  it("leaves schema-less output untouched even when it contains fences", () => {
    const output = '```json\n{"title":"x"}\n```';
    expect(parseArtifact({ name: "a" }, output)).toEqual({ ok: true, value: output });
  });
});
