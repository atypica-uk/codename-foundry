const CLEAN_MARKER = "STATUS: CLEAN";
const EDGE_DECORATION = /^[*_`"'“”‘’]+|[*_`"'“”‘’]+$/g;
const TRAILING_PUNCTUATION = /[.,;:!]+$/;

function normalizeFinalLine(line: string): string {
  let current = line.trim();
  for (;;) {
    const next = current
      .replace(EDGE_DECORATION, "")
      .replace(TRAILING_PUNCTUATION, "")
      .trim();
    if (next === current) return next.toUpperCase();
    current = next;
  }
}

/**
 * A review is clean only when its final non-empty line carries exactly
 * `STATUS: CLEAN`. Case, surrounding whitespace, markdown/quote decoration and
 * trailing sentence punctuation are tolerated. Anything else — a marker
 * described in prose, an echoed prompt, a missing marker or an unparseable
 * reply — counts as blocking.
 */
export function isCleanReview(review: unknown): boolean {
  const finalLine =
    String(review ?? "")
      .split(/\r?\n/)
      .reverse()
      .find((line) => line.trim() !== "") ?? "";
  return normalizeFinalLine(finalLine) === CLEAN_MARKER;
}
