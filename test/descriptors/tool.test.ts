import { describe, expect, it } from "vitest";
import { defineTool } from "../../src/descriptors/tool";
import { FoundryError } from "../../src/runtime/errors";

const valid = {
  name: "security_scan",
  description: "Scan a path for issues",
  input: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  execute: async (input: { path: string }) => ({ content: `scanned ${input.path}` }),
};

describe("defineTool", () => {
  it("returns the descriptor for valid input", () => {
    const tool = defineTool(valid);
    expect(tool.name).toBe("security_scan");
  });

  it("rejects a non-function execute", () => {
    try {
      defineTool({ ...valid, execute: 123 as unknown as typeof valid.execute });
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(FoundryError);
      expect((err as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("rejects an invalid name", () => {
    expect(() => defineTool({ ...valid, name: "bad name!" })).toThrowError(/Invalid/);
  });
});
