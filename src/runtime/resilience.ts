import { FoundryError, type FoundryErrorKind } from "./errors";

/** The retry policy: total attempts, initial backoff, and the backoff ceiling. */
export interface RetryConfig {
  attempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

/** The default retry policy. */
export const DEFAULT_RETRY: Readonly<RetryConfig> = Object.freeze({
  attempts: 3,
  baseDelayMs: 250,
  maxDelayMs: 5000,
});

const MODEL_PHRASE =
  /\bmodel\b[\s\S]{0,64}?\b(?:not\s+found|unknown|unavailable|does\s+not\s+exist|no\s+such)\b/i;
const MODEL_PHRASE_REVERSED =
  /\b(?:unknown|no\s+such|missing)\b[\s\S]{0,64}?\bmodel\b/i;
const NO_ROUTE_MODEL = /\bno\s+route\b[\s\S]{0,64}?\bmodel\b/i;
const TRANSIENT_PHRASE =
  /\b(?:timeout|timed\s+out|rate[\s_-]?limit|retry\s+later|fetch\s+failed|socket\s+hang\s+up|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|ENETUNREACH|EAI_AGAIN|UND_ERR_[A-Z_]+)\b/i;
const STATUS_IN_TEXT = /\b([45]\d{2})\b/;
const RETRYABLE_STATUSES = new Set([408, 425, 429]);
const ENVIRONMENT_STATUSES = new Set([401, 403]);

function invalidRetryConfig(reason: string): FoundryError {
  return new FoundryError({
    code: "INVALID_DESCRIPTOR",
    message: `Invalid retry config: ${reason}`,
  });
}

/** Resolves a partial retry policy against the defaults, validating every value. */
export function resolveRetryConfig(input: Partial<RetryConfig> = {}): RetryConfig {
  const attempts = input.attempts ?? DEFAULT_RETRY.attempts;
  const baseDelayMs = input.baseDelayMs ?? DEFAULT_RETRY.baseDelayMs;
  const maxDelayMs = input.maxDelayMs ?? DEFAULT_RETRY.maxDelayMs;

  if (!Number.isInteger(attempts) || attempts < 1) {
    throw invalidRetryConfig("attempts must be a positive integer");
  }
  if (!Number.isFinite(baseDelayMs) || baseDelayMs < 0) {
    throw invalidRetryConfig("baseDelayMs must be a non-negative number");
  }
  if (!Number.isFinite(maxDelayMs) || maxDelayMs < 0) {
    throw invalidRetryConfig("maxDelayMs must be a non-negative number");
  }

  return { attempts, baseDelayMs, maxDelayMs };
}

/** Returns the capped exponential backoff before the next attempt. */
export function retryDelayMs(config: RetryConfig, failedAttempt: number): number {
  return Math.min(config.baseDelayMs * 2 ** (failedAttempt - 1), config.maxDelayMs);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function chainOf(value: unknown): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = value;
  while (current !== undefined && current !== null && !chain.includes(current)) {
    chain.push(current);
    current = isRecord(current) ? current.cause : undefined;
  }
  return chain;
}

function messageOf(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (isRecord(value)) {
    const message = readString(value, "message");
    if (message !== undefined) return message;
  }
  return String(value);
}

interface ErrorFields {
  texts: string[];
  reasons: string[];
  names: string[];
}

function fieldsOf(chain: unknown[]): ErrorFields {
  const texts: string[] = [];
  const reasons: string[] = [];
  const names: string[] = [];

  for (const entry of chain) {
    if (typeof entry === "string") {
      texts.push(entry);
      continue;
    }
    if (!isRecord(entry)) continue;

    const name = readString(entry, "name");
    if (name !== undefined) names.push(name);

    const reason = readString(entry, "reason");
    if (reason !== undefined) reasons.push(reason);

    const message = readString(entry, "message");
    if (message !== undefined) texts.push(message);

    const type = readString(entry, "type");
    if (type !== undefined) texts.push(type);

    const detail = readString(entry, "detail");
    if (detail !== undefined) texts.push(detail);

    if (isRecord(entry.response)) {
      const body = readString(entry.response, "body");
      if (body !== undefined) texts.push(body);
    }
  }

  return { texts, reasons, names };
}

function numericStatus(chain: unknown[]): number | undefined {
  for (const entry of chain) {
    if (!isRecord(entry)) continue;
    const status = entry.status;
    if (typeof status === "number" && Number.isInteger(status)) return status;
  }
  return undefined;
}

function scannedStatus(chain: unknown[]): number | undefined {
  for (const entry of chain) {
    if (!isRecord(entry)) continue;
    const body = isRecord(entry.response) ? readString(entry.response, "body") : undefined;
    for (const text of [readString(entry, "detail"), body, readString(entry, "message")]) {
      if (text === undefined) continue;
      const match = STATUS_IN_TEXT.exec(text);
      if (match) return Number(match[1]);
    }
  }
  return undefined;
}

function kindOf(value: unknown): FoundryErrorKind {
  const chain = chainOf(value);
  const { texts, reasons, names } = fieldsOf(chain);

  if (names.some((name) => name === "AbortError")) return "environment";

  const status = numericStatus(chain) ?? scannedStatus(chain);
  if (status !== undefined) {
    if (RETRYABLE_STATUSES.has(status) || (status >= 500 && status < 600)) return "retryable";
    if (ENVIRONMENT_STATUSES.has(status)) return "environment";
  }

  const modelPhrase = texts.some(
    (text) =>
      MODEL_PHRASE.test(text) ||
      MODEL_PHRASE_REVERSED.test(text) ||
      NO_ROUTE_MODEL.test(text),
  );
  if (modelPhrase) return "model_unavailable";

  if (status !== undefined && status >= 400 && status < 500) return "environment";

  if (reasons.some((reason) => reason === "Transport" || reason === "MalformedResponse")) {
    return "retryable";
  }

  if (texts.some((text) => TRANSIENT_PHRASE.test(text))) return "retryable";

  return "environment";
}

/** Classifies an arbitrary run failure into a normalized kind-carrying `FoundryError`. */
export function classifyRunError(value: unknown): FoundryError {
  if (value instanceof FoundryError) return value;
  const kind = kindOf(value);
  return new FoundryError({
    code: kind === "model_unavailable" ? "MODEL_UNAVAILABLE" : "RUN_FAILED",
    message: messageOf(value),
    kind,
    cause: value,
  });
}
