import type { ZodType } from "zod";
import {
  parseStructuredOutput,
  type StructuredOutputSpec,
} from "../runtime/structured";

/** An artifact a step produces: a name and an optional Zod schema for structured output. */
export interface ArtifactSpec {
  name: string;
  schema?: ZodType;
  /** Repair turns for invalid structured output; an integer from 0 to 5, default 1. */
  repair?: number;
}

export type ArtifactParseResult =
  | { ok: true; value: unknown }
  | { ok: false; message: string };

export function parseArtifact(spec: ArtifactSpec, output: string): ArtifactParseResult {
  if (!spec.schema) return { ok: true, value: output };
  const structured: StructuredOutputSpec = {
    schema: spec.schema,
    ...(spec.repair === undefined ? {} : { repair: spec.repair }),
  };
  return parseStructuredOutput(
    structured,
    output,
    `Artifact "${spec.name}"`,
  );
}
