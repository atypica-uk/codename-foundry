import { z } from "zod";
import type { RunUsage } from "./events";
import { FoundryError, fromZodError } from "./errors";

/**
 * Limits for a run, step or workflow.
 *
 * At least one dimension must be defined. `maxCost` is USD and may be zero to
 * forbid spending; the other dimensions must be positive integers.
 */
export interface Budget {
  /** Maximum cost in USD; finite and greater than or equal to zero. */
  maxCost?: number;
  /** Maximum total tokens; a positive integer. */
  maxTokens?: number;
  /** Maximum model steps; a positive integer. */
  maxTurns?: number;
  /** Maximum wall-clock duration in milliseconds; a positive integer. */
  maxDurationMs?: number;
}

const dimensionNames = ["maxCost", "maxTokens", "maxTurns", "maxDurationMs"] as const;

const budgetSchema = z.strictObject({
  maxCost: z
    .number()
    .refine((value) => Number.isFinite(value), "Cost limit must be finite")
    .refine((value) => value >= 0, "Cost limit must be greater than or equal to zero")
    .optional(),
  maxTokens: z.number().int().positive("Token limit must be a positive integer").optional(),
  maxTurns: z.number().int().positive("Turn limit must be a positive integer").optional(),
  maxDurationMs: z.number().int().positive("Duration limit must be a positive integer").optional(),
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function invalid(message: string): FoundryError {
  return new FoundryError({ code: "INVALID_DESCRIPTOR", message });
}

/**
 * Validates a budget and returns the validated value.
 *
 * Throws `FoundryError("INVALID_DESCRIPTOR")` for a non-object input, an empty
 * budget, unknown keys, non-finite or negative cost, and token, turn or
 * duration limits that are not positive integers.
 */
export function validateBudget(value: unknown): Budget {
  if (!isPlainObject(value)) {
    throw invalid("Invalid budget: expected an object");
  }
  const result = budgetSchema.safeParse(value);
  if (!result.success) {
    throw fromZodError(result.error, "INVALID_DESCRIPTOR", "Invalid budget");
  }
  if (!dimensionNames.some((dimension) => result.data[dimension] !== undefined)) {
    throw invalid("Invalid budget: at least one limit is required");
  }
  return result.data;
}

/**
 * Composes budgets into the narrowest budget each dimension permits.
 *
 * Every defined dimension takes the minimum across the inputs. Returns
 * `undefined` when no dimension is defined.
 */
export function composeBudgets(...budgets: Array<Budget | undefined>): Budget | undefined {
  const composed: Budget = {};
  let defined = false;

  for (const dimension of dimensionNames) {
    let value: number | undefined;
    for (const budget of budgets) {
      const candidate = budget?.[dimension];
      if (candidate === undefined) continue;
      value = value === undefined ? candidate : Math.min(value, candidate);
    }
    if (value !== undefined) {
      composed[dimension] = value;
      defined = true;
    }
  }

  return defined ? composed : undefined;
}

/**
 * Divides additive budget dimensions across concurrent consumers.
 *
 * Cost, token and turn limits are split; duration is wall-clock and stays
 * shared. Token and turn shares are at least one so a run can still start.
 */
export function divideBudget(budget: Budget | undefined, parts: number): Budget | undefined {
  if (budget === undefined || parts <= 1) return budget;
  const divided: Budget = {};
  if (budget.maxCost !== undefined) divided.maxCost = budget.maxCost / parts;
  if (budget.maxTokens !== undefined) {
    divided.maxTokens = Math.floor(budget.maxTokens / parts);
  }
  if (budget.maxTurns !== undefined) {
    divided.maxTurns = Math.floor(budget.maxTurns / parts);
  }
  if (budget.maxDurationMs !== undefined) divided.maxDurationMs = budget.maxDurationMs;
  return divided;
}

function usedTokens(used: RunUsage): number {
  if (used.totalTokens !== undefined) return used.totalTokens;
  return (
    used.inputTokens +
    used.outputTokens +
    (used.reasoningTokens ?? 0) +
    (used.cacheReadTokens ?? 0) +
    (used.cacheWriteTokens ?? 0)
  );
}

/**
 * Returns the first dimension at or over its limit, in cost, token, turn then
 * duration order, or `undefined` when the budget is not exhausted.
 *
 * `maxCost: 0` trips against zero recorded cost. Tokens use `totalTokens` when
 * present and otherwise the sum of every token field.
 */
export function exceededDimension(budget: Budget, used: RunUsage): keyof Budget | undefined {
  if (budget.maxCost !== undefined && used.cost >= budget.maxCost) return "maxCost";
  if (budget.maxTokens !== undefined && usedTokens(used) >= budget.maxTokens) return "maxTokens";
  if (budget.maxTurns !== undefined && (used.turns ?? 0) >= budget.maxTurns) return "maxTurns";
  if (
    budget.maxDurationMs !== undefined &&
    (used.durationMs ?? 0) >= budget.maxDurationMs
  ) {
    return "maxDurationMs";
  }
  return undefined;
}

/**
 * Subtracts used amounts from a budget, clamping every dimension at zero.
 *
 * Returns `undefined` when the budget or every dimension is undefined.
 */
export function remainingBudget(
  budget: Budget | undefined,
  used: RunUsage,
): Budget | undefined {
  if (budget === undefined) return undefined;

  const remaining: Budget = {};
  let defined = false;

  if (budget.maxCost !== undefined) {
    remaining.maxCost = Math.max(0, budget.maxCost - used.cost);
    defined = true;
  }
  if (budget.maxTokens !== undefined) {
    remaining.maxTokens = Math.max(0, budget.maxTokens - usedTokens(used));
    defined = true;
  }
  if (budget.maxTurns !== undefined) {
    remaining.maxTurns = Math.max(0, budget.maxTurns - (used.turns ?? 0));
    defined = true;
  }
  if (budget.maxDurationMs !== undefined) {
    remaining.maxDurationMs = Math.max(0, budget.maxDurationMs - (used.durationMs ?? 0));
    defined = true;
  }

  return defined ? remaining : undefined;
}

/** Returns whether any defined dimension of the budget is at or over its limit. */
export function isBudgetExhausted(budget: Budget, used: RunUsage): boolean {
  return exceededDimension(budget, used) !== undefined;
}
