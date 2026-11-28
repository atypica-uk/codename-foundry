import type { ZodError } from "zod";
import type { Json } from "../types";

export type FoundryErrorCode =
  | "INVALID_DESCRIPTOR"
  | "UNKNOWN_AGENT"
  | "UNKNOWN_TOOL"
  | "MODEL_RESOLUTION_FAILED"
  | "RUNTIME_BOOT_FAILED"
  | "RUN_FAILED"
  | "ABORTED";

export interface FoundryErrorOptions {
  code: FoundryErrorCode;
  message: string;
  details?: Json;
  retryable?: boolean;
  cause?: unknown;
}

export class FoundryError extends Error {
  readonly code: FoundryErrorCode;
  readonly details?: Json;
  readonly retryable: boolean;

  constructor(options: FoundryErrorOptions) {
    super(options.message);
    this.name = "FoundryError";
    this.code = options.code;
    this.details = options.details;
    this.retryable = options.retryable ?? false;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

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
