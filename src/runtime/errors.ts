import type { ZodError } from "zod";
import type { Json } from "../types";

/**
 * The set of normalized foundation error codes.
 *
 * This is a stable, bounded label set intended for metrics and logs. Adding a
 * code is a minor change; renaming or removing one is breaking.
 */
export type FoundryErrorCode =
  | "INVALID_DESCRIPTOR"
  | "UNKNOWN_AGENT"
  | "RUNTIME_BOOT_FAILED"
  | "RUN_FAILED"
  | "COMMAND_FAILED"
  | "MODEL_UNAVAILABLE"
  | "ARTIFACT_VALIDATION_FAILED"
  | "REPO_STATE_FAILED"
  | "BUDGET_EXCEEDED"
  | "VERIFY_FAILED";

/**
 * The failure disposition used to decide whether a run may be retried or
 * failed over.
 *
 * This is also a stable, bounded label set for metrics and logs. Adding a kind
 * is a minor change; renaming or removing one is breaking.
 */
export type FoundryErrorKind = "environment" | "retryable" | "model_unavailable";

/** Options for constructing a `FoundryError`. */
export interface FoundryErrorOptions {
  code: FoundryErrorCode;
  message: string;
  details?: Json;
  kind?: FoundryErrorKind;
  retryable?: boolean;
  cause?: unknown;
}

/** The single normalized error type thrown across the foundation. */
export class FoundryError extends Error {
  readonly code: FoundryErrorCode;
  readonly details?: Json;
  readonly kind: FoundryErrorKind;
  readonly retryable: boolean;

  constructor(options: FoundryErrorOptions) {
    super(options.message);
    this.name = "FoundryError";
    this.code = options.code;
    this.details = options.details;
    this.kind = options.kind ?? (options.retryable ? "retryable" : "environment");
    this.retryable = options.retryable ?? this.kind === "retryable";
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

/** Narrows an unknown value to `FoundryError`. */
export function isFoundryError(value: unknown): value is FoundryError {
  return value instanceof FoundryError;
}

export function fromZodError(
  error: ZodError,
  code: FoundryErrorCode,
  message?: string,
): FoundryError {
  return new FoundryError({
    code,
    message: message ?? "Invalid input",
    details: {
      issues: error.issues.map((issue) => ({
        path: issue.path.map(String),
        message: issue.message,
      })),
    },
  });
}

export function normalizeError(
  value: unknown,
  code: FoundryErrorCode,
  message?: string,
): FoundryError {
  if (isFoundryError(value)) return value;
  if (value instanceof Error) {
    return new FoundryError({ code, message: message ?? value.message, cause: value });
  }
  return new FoundryError({ code, message: message ?? String(value), cause: value });
}
