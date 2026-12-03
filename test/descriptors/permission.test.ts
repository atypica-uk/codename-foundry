import { describe, expect, it } from "vitest";
import {
  normalizePermissionRules,
  permissionAction,
  permissionRuleSchema,
} from "../../src/descriptors/permission";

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

describe("permissionAction", () => {
  it("maps write to edit and leaves other actions unchanged", () => {
    expect(permissionAction("write")).toBe("edit");
    expect(permissionAction("read")).toBe("read");
    expect(permissionAction("*")).toBe("*");
  });
});

describe("normalizePermissionRules", () => {
  it("maps actions while preserving resources and effects without mutating the input", () => {
    const rules = [
      { action: "write", resource: "/a/**", effect: "allow" as const },
      { action: "read", resource: "*", effect: "deny" as const },
    ];

    const normalized = normalizePermissionRules(rules);

    expect(normalized).toEqual([
      { action: "edit", resource: "/a/**", effect: "allow" },
      { action: "read", resource: "*", effect: "deny" },
    ]);
    expect(rules[0]!.action).toBe("write");
    expect(normalized).not.toBe(rules);
  });
});
