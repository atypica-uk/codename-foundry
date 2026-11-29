import { describe, expect, it } from "vitest";
import { newID } from "../../src/runtime/ids";

describe("newID", () => {
  it("uses the given prefix", () => {
    expect(newID("run").startsWith("run_")).toBe(true);
    expect(newID("wf").startsWith("wf_")).toBe(true);
  });

  it("returns unique values", () => {
    expect(newID("run")).not.toBe(newID("run"));
  });
});
