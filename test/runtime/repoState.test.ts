import { describe, expect, it } from "vitest";
import { FoundryError } from "../../src/runtime/errors";
import { isRepoState, validateRepoCapture } from "../../src/runtime/repoState";

function errorOf(fn: () => unknown): FoundryError {
  try {
    fn();
  } catch (error) {
    return error as FoundryError;
  }
  throw new Error("expected the call to throw");
}

describe("validateRepoCapture", () => {
  it('accepts "all"', () => {
    expect(validateRepoCapture("all")).toBe("all");
  });

  it("accepts a non-empty array of unique known captures", () => {
    expect(validateRepoCapture(["head", "tree", "status", "diff"])).toEqual([
      "head",
      "tree",
      "status",
      "diff",
    ]);
    expect(validateRepoCapture(["diff"])).toEqual(["diff"]);
    expect(validateRepoCapture(["status"])).toEqual(["status"]);
  });

  it("rejects an empty array", () => {
    const error = errorOf(() => validateRepoCapture([]));
    expect(error).toBeInstanceOf(FoundryError);
    expect(error.code).toBe("INVALID_DESCRIPTOR");
  });

  it("rejects duplicates", () => {
    const error = errorOf(() => validateRepoCapture(["head", "head"]));
    expect(error).toBeInstanceOf(FoundryError);
    expect(error.code).toBe("INVALID_DESCRIPTOR");
  });

  it("rejects unknown capture names", () => {
    for (const value of [["HEAD"], ["treeish"], ["head", "index"]]) {
      const error = errorOf(() => validateRepoCapture(value));
      expect(error.code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("rejects non-string entries", () => {
    for (const value of [[1], [null], [{}], [["head"]]]) {
      const error = errorOf(() => validateRepoCapture(value));
      expect(error.code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("rejects values that are not an array or \"all\"", () => {
    for (const value of [null, undefined, true, 42, "head", {}, { capture: ["head"] }]) {
      const error = errorOf(() => validateRepoCapture(value));
      expect(error.code).toBe("INVALID_DESCRIPTOR");
    }
  });
});

describe("isRepoState", () => {
  it("accepts a minimal state", () => {
    expect(isRepoState({ dirty: false, status: "", changedFiles: [] })).toBe(true);
  });

  it("accepts a full state", () => {
    expect(
      isRepoState({
        head: "a".repeat(40),
        tree: "b".repeat(40),
        dirty: true,
        status: " M file.txt\n",
        changedFiles: ["file.txt"],
        diff: "diff --git a/file.txt b/file.txt\n",
        truncated: true,
      }),
    ).toBe(true);
  });

  it("rejects a missing or non-boolean dirty flag", () => {
    expect(isRepoState({ status: "", changedFiles: [] })).toBe(false);
    expect(isRepoState({ dirty: "yes", status: "", changedFiles: [] })).toBe(false);
  });

  it("rejects a missing or non-string status", () => {
    expect(isRepoState({ dirty: false, changedFiles: [] })).toBe(false);
    expect(isRepoState({ dirty: false, status: 1, changedFiles: [] })).toBe(false);
    expect(isRepoState({ dirty: false, status: null, changedFiles: [] })).toBe(false);
  });

  it("rejects malformed changedFiles", () => {
    expect(isRepoState({ dirty: false, status: "" })).toBe(false);
    expect(isRepoState({ dirty: false, status: "", changedFiles: "file.txt" })).toBe(false);
    expect(isRepoState({ dirty: false, status: "", changedFiles: [1] })).toBe(false);
    expect(isRepoState({ dirty: false, status: "", changedFiles: [null] })).toBe(false);
  });

  it("rejects wrong optional field types", () => {
    for (const value of [
      { dirty: false, status: "", changedFiles: [], head: 1 },
      { dirty: false, status: "", changedFiles: [], tree: null },
      { dirty: false, status: "", changedFiles: [], diff: {} },
      { dirty: false, status: "", changedFiles: [], truncated: "yes" },
    ]) {
      expect(isRepoState(value)).toBe(false);
    }
  });

  it("rejects unknown keys", () => {
    expect(isRepoState({ dirty: false, status: "", changedFiles: [], extra: true })).toBe(false);
    expect(isRepoState({ dirty: false, status: "", changedFiles: [], HEAD: "abc" })).toBe(false);
  });

  it("rejects non-object values", () => {
    for (const value of [null, undefined, "state", 1, true, [], ["head"]]) {
      expect(isRepoState(value)).toBe(false);
    }
  });
});
