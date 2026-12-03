import { z } from "zod";

export const permissionRuleSchema = z.strictObject({
  action: z.string().min(1),
  resource: z.string().min(1),
  effect: z.enum(["allow", "deny", "ask"]),
});

/** A permission rule: an `action`/`resource` pattern with an `allow`/`deny`/`ask` effect. */
export type PermissionRule = z.infer<typeof permissionRuleSchema>;

/** Maps a descriptor permission action to the OpenCode action that governs it (`write` → `edit`). */
export function permissionAction(action: string): string {
  return action === "write" ? "edit" : action;
}

/** Returns the rules with their actions normalized for OpenCode, without mutating the input. */
export function normalizePermissionRules(rules: readonly PermissionRule[]): PermissionRule[] {
  return rules.map((rule) => ({
    action: permissionAction(rule.action),
    resource: rule.resource,
    effect: rule.effect,
  }));
}
