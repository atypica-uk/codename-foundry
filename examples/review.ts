const CLEAN_MARKER = "STATUS: CLEAN";

/**
 * A review is clean only when its final non-empty line is exactly
 * `STATUS: CLEAN`. Anything else — a marker described in prose, an echoed
 * prompt, a missing marker or an unparseable reply — counts as blocking.
 */
export function isCleanReview(review: unknown): boolean {
  const lines = String(review ?? "").trim().split(/\r?\n/);
  const lastLine = lines[lines.length - 1]?.trim() ?? "";
  return lastLine.toUpperCase() === CLEAN_MARKER;
}
