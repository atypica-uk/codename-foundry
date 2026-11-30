import { z } from "zod";
import { fromZodError } from "../runtime/errors";

export const modelTierSchema = z.enum(["fast", "balanced", "powerful"]);
/** Provider-agnostic capability tiers. */
export type ModelTier = z.infer<typeof modelTierSchema>;

export const modelRefSchema = z.union([
  z.strictObject({ tier: modelTierSchema }),
  z.strictObject({ providerID: z.string().min(1), modelID: z.string().min(1) }),
]);
/** A model reference: a `tier` alias or an explicit `{ providerID, modelID }`. */
export type ModelRef = z.infer<typeof modelRefSchema>;

const concreteModelSchema = z.strictObject({
  providerID: z.string().min(1),
  modelID: z.string().min(1),
});
/** A resolved concrete model (`{ providerID, modelID }`). */
export type ConcreteModel = z.infer<typeof concreteModelSchema>;

export const modelPolicySchema = z.strictObject({
  tiers: z.strictObject({
    fast: concreteModelSchema,
    balanced: concreteModelSchema,
    powerful: concreteModelSchema,
  }),
  defaultTier: modelTierSchema,
});
/** Maps capability tiers to concrete models and sets the default tier. */
export type ModelPolicy = z.infer<typeof modelPolicySchema>;

/** Validates and returns a `ModelPolicy`; throws `FoundryError("INVALID_DESCRIPTOR")` on invalid input. */
export function defineModelPolicy(input: unknown): ModelPolicy {
  const result = modelPolicySchema.safeParse(input);
  if (!result.success) {
    throw fromZodError(result.error, "INVALID_DESCRIPTOR", "Invalid model policy");
  }
  return result.data;
}

/** Resolves a `ModelRef` (or the policy default) to a concrete `{ providerID, modelID }`. */
export function resolveModel(
  ref: ModelRef | undefined,
  policy: ModelPolicy,
): ConcreteModel {
  if (!ref) return { ...policy.tiers[policy.defaultTier] };
  if ("tier" in ref) return { ...policy.tiers[ref.tier] };
  return { providerID: ref.providerID, modelID: ref.modelID };
}
