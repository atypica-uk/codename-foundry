import type { ZodType } from "zod";
import { FoundryError } from "./errors";

/** The maximum number of repair turns for one structured output. */
export const MAX_OUTPUT_REPAIRS = 5;

/** The default number of repair turns for one structured output. */
export const DEFAULT_OUTPUT_REPAIRS = 1;

/** A structured output schema and its bounded repair budget. */
export interface StructuredOutputSpec {
  schema: ZodType;
  /** Repair turns after invalid output; an integer from 0 to 5, default 1. */
  repair?: number;
}

/** The result of extracting and validating a structured value. */
export type StructuredParseResult =
  | { ok: true; value: unknown }
  | { ok: false; message: string };

const FENCED_JSON = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i;

function extractStructured(value: string): { found: true; value: unknown } | { found: false } {
  const trimmed = value.trim();
  try {
    return { found: true, value: JSON.parse(trimmed) };
  } catch {
    const match = FENCED_JSON.exec(trimmed);
    if (!match) return { found: false };
    try {
      return { found: true, value: JSON.parse(match[1]) };
    } catch {
      return { found: false };
    }
  }
}

function invalid(message: string): never {
  throw new FoundryError({ code: "INVALID_DESCRIPTOR", message });
}

/** Validates a structured output spec; used by run output and artifact options. */
export function validateStructuredOutput(value: unknown): StructuredOutputSpec {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    invalid("Invalid structured output: expected an object");
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "schema" && key !== "repair") {
      invalid(`Invalid structured output: unknown key "${key}"`);
    }
  }
  if (
    typeof record.schema !== "object" ||
    record.schema === null ||
    typeof (record.schema as { safeParse?: unknown }).safeParse !== "function"
  ) {
    invalid("Invalid structured output: schema must be a Zod schema");
  }
  if (
    record.repair !== undefined &&
    (!Number.isInteger(record.repair) ||
      (record.repair as number) < 0 ||
      (record.repair as number) > MAX_OUTPUT_REPAIRS)
  ) {
    invalid(`Invalid structured output: repair must be an integer from 0 to ${MAX_OUTPUT_REPAIRS}`);
  }
  return {
    schema: record.schema as ZodType,
    ...(record.repair === undefined ? {} : { repair: record.repair as number }),
  };
}

/** Returns the bounded repair count for a structured output spec. */
export function outputRepairCount(spec: StructuredOutputSpec): number {
  const repair = spec.repair ?? DEFAULT_OUTPUT_REPAIRS;
  return Math.min(Math.max(0, Math.floor(repair)), MAX_OUTPUT_REPAIRS);
}

/** Extracts and validates a structured value from model output. */
export function parseStructuredOutput(
  spec: StructuredOutputSpec,
  output: string,
  label = "Structured output",
): StructuredParseResult {
  const extracted = extractStructured(output);
  if (!extracted.found) {
    return { ok: false, message: `${label} is not valid JSON` };
  }
  const result = spec.schema.safeParse(extracted.value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue.path.join(".");
    const location = path ? `${path}: ` : "";
    return {
      ok: false,
      message: `${label} failed schema validation: ${location}${issue.message}`,
    };
  }
  return { ok: true, value: result.data };
}

/** Builds the repair prompt for one validation failure. */
export function repairPrompt(message: string): string {
  return `${message}. Return only the corrected JSON value now, with no prose or code fences.`;
}
