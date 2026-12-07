import { FoundryError } from "./errors";

/** Additional system instructions for one run or step. */
export interface RunSystemInstruction {
  /** Text appended to the agent's system instructions for this run. */
  append: string;
}

function invalid(message: string): never {
  throw new FoundryError({ code: "INVALID_DESCRIPTOR", message });
}

/**
 * Validates a per-run system instruction.
 *
 * Only `append` is supported in v1. The object is strict: unknown keys, a
 * non-object value, or an empty append string is `INVALID_DESCRIPTOR`.
 */
export function validateRunSystem(value: unknown): RunSystemInstruction {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    invalid("Invalid system instruction: expected an object");
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "append") invalid(`Invalid system instruction: unknown key "${key}"`);
  }
  if (typeof record.append !== "string" || record.append.trim() === "") {
    invalid("Invalid system instruction: append must be a non-empty string");
  }
  return { append: record.append };
}

/** Prefixes a prompt with a system instruction when the host has no instruction API. */
export function systemPrompt(prompt: string, instruction: RunSystemInstruction): string {
  return `<system_append>\n${instruction.append}\n</system_append>\n\n${prompt}`;
}
