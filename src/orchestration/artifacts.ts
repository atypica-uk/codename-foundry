import type { ZodType } from "zod";

/** An artifact a step produces: a name and an optional Zod schema for structured output. */
export interface ArtifactSpec {
  name: string;
  schema?: ZodType;
}

export type ArtifactParseResult =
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

export function parseArtifact(spec: ArtifactSpec, output: string): ArtifactParseResult {
  if (!spec.schema) return { ok: true, value: output };
  const extracted = extractStructured(output);
  if (!extracted.found) {
    return { ok: false, message: `Artifact "${spec.name}" is not valid JSON` };
  }
  const result = spec.schema.safeParse(extracted.value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue.path.join(".");
    const location = path ? `${path}: ` : "";
    return {
      ok: false,
      message: `Artifact "${spec.name}" failed schema validation: ${location}${issue.message}`,
    };
  }
  return { ok: true, value: result.data };
}
