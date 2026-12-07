import { describe, expect, it } from "vitest";
import { FoundryError } from "../../src/runtime/errors";
import { systemPrompt, validateRunSystem } from "../../src/runtime/system";

function expectInvalid(value: unknown): void {
  try {
    validateRunSystem(value);
  } catch (error) {
    expect(error).toBeInstanceOf(FoundryError);
    expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    return;
  }
  throw new Error("expected INVALID_DESCRIPTOR");
}

describe("validateRunSystem", () => {
  it("accepts an append instruction", () => {
    expect(validateRunSystem({ append: "Stage instructions." })).toEqual({
      append: "Stage instructions.",
    });
  });

  it("rejects unknown keys, empty text and non-objects", () => {
    for (const value of [
      { append: "" },
      { append: "   " },
      { append: 1 },
      { append: "ok", replace: "no" },
      { append: "ok", extra: true },
      "append",
      ["append"],
      null,
    ]) {
      expectInvalid(value);
    }
  });

  it("prefixes a prompt for hosts without an instruction API", () => {
    expect(systemPrompt("do the work", { append: "Be terse." })).toBe(
      "<system_append>\nBe terse.\n</system_append>\n\ndo the work",
    );
  });
});
