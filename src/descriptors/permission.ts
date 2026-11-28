import { z } from "zod";

export const permissionRuleSchema = z.strictObject({
  action: z.string().min(1),
  resource: z.string().min(1),
  effect: z.enum(["allow", "deny", "ask"]),
});

export type PermissionRule = z.infer<typeof permissionRuleSchema>;
