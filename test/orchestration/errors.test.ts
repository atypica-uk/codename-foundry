import { describe, expect, it } from "vitest";
import { FoundryError, isFoundryError } from "../../src/runtime/errors";
import { WorkflowError } from "../../src/orchestration/errors";

describe("WorkflowError", () => {
  it("is a FoundryError carrying a code and stepID", () => {
    const err = new WorkflowError({ code: "RUN_FAILED", message: "boom", stepID: "s1" });
    expect(err).toBeInstanceOf(FoundryError);
    expect(isFoundryError(err)).toBe(true);
    expect(err.code).toBe("RUN_FAILED");
    expect(err.stepID).toBe("s1");
    expect(err.name).toBe("WorkflowError");
  });

  it("allows an omitted stepID", () => {
    expect(new WorkflowError({ code: "RUN_FAILED", message: "x" }).stepID).toBeUndefined();
  });
});
