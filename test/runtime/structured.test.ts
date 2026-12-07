import { describe, expect, it } from "vitest";
import { z } from "zod";
import { FoundryError } from "../../src/runtime/errors";
import {
  DEFAULT_OUTPUT_REPAIRS,
  MAX_OUTPUT_REPAIRS,
  outputRepairCount,
  parseStructuredOutput,
  repairPrompt,
  validateStructuredOutput,
} from "../../src/runtime/structured";

function expectInvalid(value: unknown): void {
  try {
    validateStructuredOutput(value);
  } catch (error) {
    expect(error).toBeInstanceOf(FoundryError);
    expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    return;
  }
  throw new Error("expected INVALID_DESCRIPTOR");
}

const schema = z.object({ answer: z.string() });

describe("structured output", () => {
  it("validates a schema and repair bound", () => {
    expect(validateStructuredOutput({ schema })).toEqual({ schema });
    expect(validateStructuredOutput({ schema, repair: 0 })).toEqual({
      schema,
      repair: 0,
    });
    expect(validateStructuredOutput({ schema, repair: MAX_OUTPUT_REPAIRS })).toEqual({
      schema,
      repair: MAX_OUTPUT_REPAIRS,
    });
  });

  it("rejects unknown keys, non-schemas and out-of-range repairs", () => {
    for (const value of [
      { schema, repair: -1 },
      { schema, repair: MAX_OUTPUT_REPAIRS + 1 },
      { schema, repair: 1.5 },
      { schema, extra: true },
      { schema: {} },
      { schema: null },
      [],
      null,
    ]) {
      expectInvalid(value);
    }
  });

  it("parses plain and fenced JSON", () => {
    expect(parseStructuredOutput({ schema }, '{"answer":"ok"}')).toEqual({
      ok: true,
      value: { answer: "ok" },
    });
    expect(parseStructuredOutput({ schema }, '```json\n{"answer":"ok"}\n```')).toEqual({
      ok: true,
      value: { answer: "ok" },
    });
  });

  it("reports a JSON error or the first schema issue", () => {
    expect(parseStructuredOutput({ schema }, "nope")).toEqual({
      ok: false,
      message: "Structured output is not valid JSON",
    });
    expect(parseStructuredOutput({ schema }, '{"answer":1}', "Run output")).toEqual({
      ok: false,
      message: "Run output failed schema validation: answer: Invalid input: expected string, received number",
    });
  });

  it("resolves and clamps the repair count and builds the prompt", () => {
    expect(outputRepairCount({ schema })).toBe(DEFAULT_OUTPUT_REPAIRS);
    expect(outputRepairCount({ schema, repair: 0 })).toBe(0);
    expect(outputRepairCount({ schema, repair: 99 })).toBe(MAX_OUTPUT_REPAIRS);
    expect(repairPrompt("bad")).toContain("bad");
    expect(repairPrompt("bad")).toContain("corrected JSON");
  });
});
