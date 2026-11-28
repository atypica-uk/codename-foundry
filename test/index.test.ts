import { describe, expect, it } from "vitest";
import { VERSION } from "../src/index";

describe("package", () => {
  it("exposes a version string", () => {
    expect(VERSION).toBeTypeOf("string");
  });
});
