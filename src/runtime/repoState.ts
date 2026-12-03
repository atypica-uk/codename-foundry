import { FoundryError } from "./errors";

/**
 * A repository state field a step may capture.
 *
 * `"status"` is a readability alias: status is always captured, so including it
 * changes nothing. `"head"` and `"tree"` are omitted in an unborn repository,
 * and `"diff"` is computed against the empty tree there.
 */
export type RepoCapture = "head" | "tree" | "status" | "diff";

/**
 * The repository state captured for one step.
 *
 * `dirty`, `status` and `changedFiles` are always present and reflect the
 * working tree versus HEAD (including non-ignored untracked files). `head`,
 * `tree` and `diff` are present only when requested; `diff` is `""` when there
 * are no changes and `truncated` is set only when the diff exceeded its cap.
 *
 * Status and diff text can contain secrets from the repository; treat a
 * captured state as sensitive.
 */
export interface RepoState {
  /** The commit ID of HEAD; omitted in an unborn repository. */
  head?: string;
  /** The tree ID of HEAD; omitted in an unborn repository. */
  tree?: string;
  /** Whether status entries or non-ignored untracked files exist. */
  dirty: boolean;
  /** Rendered porcelain v1 status lines, empty when clean. */
  status: string;
  /** Status paths plus non-ignored untracked files, relative to the run directory. */
  changedFiles: string[];
  /** Changes versus HEAD (or the empty tree when unborn), possibly truncated. */
  diff?: string;
  /** Whether the diff exceeded the capture cap. */
  truncated?: boolean;
}

const CAPTURES: readonly RepoCapture[] = Object.freeze(["head", "tree", "status", "diff"]);

const knownCaptures = new Set<string>(CAPTURES);

const repoStateKeys = new Set(["head", "tree", "dirty", "status", "changedFiles", "diff", "truncated"]);

const stringKeys = ["head", "tree", "status", "diff"] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function invalid(message: string): FoundryError {
  return new FoundryError({ code: "INVALID_DESCRIPTOR", message });
}

/**
 * Validates a capture selection and returns the normalized selection.
 *
 * Accepts `"all"` or a non-empty array of known capture names without
 * duplicates. Throws `FoundryError("INVALID_DESCRIPTOR")` for anything else.
 */
export function validateRepoCapture(value: unknown): RepoCapture[] | "all" {
  if (value === "all") return "all";
  if (!Array.isArray(value)) {
    throw invalid('Invalid repository capture: expected "all" or an array');
  }
  if (value.length === 0) {
    throw invalid("Invalid repository capture: the array must not be empty");
  }
  const selected: RepoCapture[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") {
      throw invalid("Invalid repository capture: entries must be strings");
    }
    if (!knownCaptures.has(entry)) {
      throw invalid(`Unknown repository capture "${entry}"`);
    }
    if (seen.has(entry)) {
      throw invalid(`Duplicate repository capture "${entry}"`);
    }
    seen.add(entry);
    selected.push(entry as RepoCapture);
  }
  return selected;
}

/**
 * Narrows an untrusted value to a well-formed {@link RepoState}.
 *
 * Used by the host client to validate the container's control response. The
 * value must be a plain object with known keys, a boolean `dirty`, a string
 * `status`, an array of string `changedFiles`, and string
 * `head`/`tree`/`diff` and boolean `truncated` when present.
 */
export function isRepoState(value: unknown): value is RepoState {
  if (!isPlainObject(value)) return false;
  for (const key of Object.keys(value)) {
    if (!repoStateKeys.has(key)) return false;
  }
  if (typeof value.dirty !== "boolean") return false;
  if (typeof value.status !== "string") return false;
  if (
    !Array.isArray(value.changedFiles) ||
    !value.changedFiles.every((entry) => typeof entry === "string")
  ) {
    return false;
  }
  for (const key of stringKeys) {
    if (key in value && typeof value[key] !== "string") return false;
  }
  if ("truncated" in value && typeof value.truncated !== "boolean") return false;
  return true;
}
