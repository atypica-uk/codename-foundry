import { describe, expect, it } from "vitest";
import { permissionRuleSchema } from "../../src/descriptors/permission";

describe("permissionRuleSchema", () => {
  it("accepts a valid rule", () => {
    const rule = { action: "edit", resource: "/a/**", effect: "allow" as const };
    expect(permissionRuleSchema.parse(rule)).toEqual(rule);
  });

  it("rejects an unknown effect", () => {
    expect(
      permissionRuleSchema.safeParse({ action: "edit", resource: "/a", effect: "maybe" }).success,
    ).toBe(false);
  });

  it("rejects unknown fields (strict)", () => {
    expect(
      permissionRuleSchema.safeParse({ action: "a", resource: "b", effect: "allow", extra: 1 }).success,
    ).toBe(false);
  });
});
