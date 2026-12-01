const CLEAN_MARKER = "STATUS: CLEAN";
const EDGE_DECORATION = /^[*_`"'“”‘’]+|[*_`"'“”‘’]+$/g;
const TRAILING_PUNCTUATION = /[.,;:!]+$/;

/**
 * A review is clean only when its final non-empty line carries exactly
 * `STATUS: CLEAN`. Case, surrounding whitespace, one layer of markdown or
 * quote decoration and trailing sentence punctuation are tolerated. Anything
 * else — a marker described in prose, an echoed prompt, a missing marker or an
 * unparseable reply — counts as blocking.
 */
export function isCleanReview(review: unknown): boolean {
  const finalLine =
    String(review ?? "")
      .split(/\r?\n/)
      .reverse()
      .find((line) => line.trim() !== "") ?? "";
  const normalized = finalLine
    .trim()
    .replace(EDGE_DECORATION, "")
    .replace(TRAILING_PUNCTUATION, "")
    .trim()
    .toUpperCase();
  return normalized === CLEAN_MARKER;
}
