import type { ZodType } from "zod";

/** An artifact a step produces: a name and an optional Zod schema for structured output. */
export interface ArtifactSpec {
  name: string;
  schema?: ZodType;
}

export type ArtifactParseResult =
  | { ok: true; value: unknown }
  | { ok: false; message: string };

export function parseArtifact(spec: ArtifactSpec, output: string): ArtifactParseResult {
  if (!spec.schema) return { ok: true, value: output };
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return { ok: false, message: `Artifact "${spec.name}" is not valid JSON` };
  }
  const result = spec.schema.safeParse(parsed);
  if (!result.success) {
    return { ok: false, message: `Artifact "${spec.name}" failed schema validation` };
  }
  return { ok: true, value: result.data };
}
