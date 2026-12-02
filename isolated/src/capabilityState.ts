import path from "node:path";

/** Session identifiers must be safe to use as a single path segment. */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/** The maximum accepted session identifier length. */
export const MAX_SESSION_ID_LENGTH = 128;

/** The per-session capability state written by the control server and read by the guard. */
export interface CapabilityState {
  tools?: string[];
  paths?: string[];
  allowShell?: boolean;
}

/** Raised when a capability state value does not match the shared schema. */
export class CapabilityStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CapabilityStateError";
  }
}

/** The directory holding per-session capability files under the state root. */
export function capabilityStateDirectory(stateDirectory: string): string {
  return path.join(stateDirectory, "caps");
}

/**
 * Returns the state file path for a session.
 *
 * The session identifier is validated before use so it can never traverse out
 * of the capability directory.
 */
export function capabilityStatePath(stateDirectory: string, sessionID: string): string {
  if (!isValidSessionID(sessionID)) {
    throw new CapabilityStateError(`Invalid session id: ${JSON.stringify(sessionID)}`);
  }
  return path.join(capabilityStateDirectory(stateDirectory), `${sessionID}.json`);
}

/** Narrows a value to an acceptable session identifier. */
export function isValidSessionID(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_SESSION_ID_LENGTH &&
    SESSION_ID_PATTERN.test(value)
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function stringArray(value: unknown, field: string, absolute: boolean): string[] {
  if (!Array.isArray(value)) {
    throw new CapabilityStateError(`capability ${field} must be an array`);
  }
  return value.map((entry) => {
    if (typeof entry !== "string" || entry === "") {
      throw new CapabilityStateError(`capability ${field} entries must be non-empty strings`);
    }
    if (entry.includes("\0")) {
      throw new CapabilityStateError(`capability ${field} entries must not contain null bytes`);
    }
    if (absolute && !path.posix.isAbsolute(entry)) {
      throw new CapabilityStateError(`capability ${field} entries must be absolute: ${entry}`);
    }
    return entry;
  });
}

/**
 * Parses and validates a capability state value against the shared schema.
 *
 * Unknown keys, wrong types, empty strings, null bytes and relative container
 * paths are rejected so a malformed value can never silently widen access.
 */
export function parseCapabilityState(input: unknown): CapabilityState {
  if (!isPlainObject(input)) {
    throw new CapabilityStateError("capability state must be an object");
  }
  const state: CapabilityState = {};
  for (const key of Object.keys(input)) {
    if (key !== "tools" && key !== "paths" && key !== "allowShell") {
      throw new CapabilityStateError(`unknown capability field: ${key}`);
    }
  }
  if (Object.hasOwn(input, "tools")) state.tools = stringArray(input.tools, "tools", false);
  if (Object.hasOwn(input, "paths")) state.paths = stringArray(input.paths, "paths", true);
  if (Object.hasOwn(input, "allowShell")) {
    if (typeof input.allowShell !== "boolean") {
      throw new CapabilityStateError("capability allowShell must be a boolean");
    }
    state.allowShell = input.allowShell;
  }
  return state;
}

/** Serializes a validated capability state for the state file or the wire. */
export function serializeCapabilityState(state: CapabilityState): string {
  return `${JSON.stringify(state)}\n`;
}
