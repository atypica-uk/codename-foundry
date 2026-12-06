import { z } from "zod";

export const taskPlanSchema = z
  .strictObject({
    tasks: z
      .array(
        z.strictObject({
          id: z
            .string()
            .min(1)
            .regex(/^[a-z0-9][a-z0-9-]*$/, "task id must be a lowercase slug"),
          title: z.string().min(1),
          description: z.string().min(1),
          acceptanceCriteria: z.array(z.string().min(1)),
        }),
      )
      .min(1),
  })
  .superRefine((plan, ctx) => {
    const seen = new Set<string>();
    for (const [index, task] of plan.tasks.entries()) {
      if (seen.has(task.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["tasks", index, "id"],
          message: `duplicate task id "${task.id}"`,
        });
      }
      seen.add(task.id);
    }
  });

export type TaskPlan = z.infer<typeof taskPlanSchema>;
export type Task = TaskPlan["tasks"][number];
