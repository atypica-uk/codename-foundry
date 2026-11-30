import { z } from "zod";
import { fromZodError } from "../runtime/errors";
import { modelRefSchema } from "./model";
import { permissionRuleSchema } from "./permission";

export const agentDescriptorSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  description: z.string().min(1),
  system: z.string().min(1),
  name: z.string().min(1).optional(),
  model: modelRefSchema.optional(),
  tools: z.array(z.string().min(1)).optional(),
  permissions: z.array(permissionRuleSchema).optional(),
  mode: z.enum(["primary", "subagent"]).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

/** A declarative definition of an agent: identity, prompt, model, and capabilities. */
export type AgentDescriptor = z.infer<typeof agentDescriptorSchema>;

/** Validates and returns an `AgentDescriptor`; throws `FoundryError("INVALID_DESCRIPTOR")` on invalid input. */
export function defineAgent(input: unknown): AgentDescriptor {
  const result = agentDescriptorSchema.safeParse(input);
  if (!result.success) {
    throw fromZodError(result.error, "INVALID_DESCRIPTOR", "Invalid agent descriptor");
  }
  return result.data;
}
