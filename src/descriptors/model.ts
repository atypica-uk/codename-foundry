import { z } from "zod";
import { fromZodError } from "../runtime/errors";

export const modelTierSchema = z.enum(["fast", "balanced", "powerful"]);
export type ModelTier = z.infer<typeof modelTierSchema>;

export const modelRefSchema = z.union([
  z.strictObject({ tier: modelTierSchema }),
  z.strictObject({ providerID: z.string().min(1), modelID: z.string().min(1) }),
]);
export type ModelRef = z.infer<typeof modelRefSchema>;

const concreteModelSchema = z.strictObject({
  providerID: z.string().min(1),
  modelID: z.string().min(1),
});
export type ConcreteModel = z.infer<typeof concreteModelSchema>;

export const modelPolicySchema = z.strictObject({
  tiers: z.strictObject({
    fast: concreteModelSchema,
    balanced: concreteModelSchema,
    powerful: concreteModelSchema,
  }),
  defaultTier: modelTierSchema,
});
export type ModelPolicy = z.infer<typeof modelPolicySchema>;

export function defineModelPolicy(input: unknown): ModelPolicy {
  const result = modelPolicySchema.safeParse(input);
  if (!result.success) {
    throw fromZodError(result.error, "INVALID_DESCRIPTOR", "Invalid model policy");
  }
  return result.data;
}

export function resolveModel(
  ref: ModelRef | undefined,
  policy: ModelPolicy,
): ConcreteModel {
  if (!ref) return { ...policy.tiers[policy.defaultTier] };
  if ("tier" in ref) return { ...policy.tiers[ref.tier] };
  return { providerID: ref.providerID, modelID: ref.modelID };
}
