import { z } from "zod";

const taskID = z
  .string()
  .min(1)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "task id must be a lowercase slug");

export const taskPlanSchema = z
  .strictObject({
    tasks: z
      .array(
        z.strictObject({
          id: taskID,
          title: z.string().min(1),
          description: z.string().min(1),
          acceptanceCriteria: z.array(z.string().min(1)),
          dependsOn: z.array(taskID).optional(),
        }),
      )
      .min(1),
  })
  .superRefine((plan, ctx) => {
    const seen = new Set<string>();
    const byID = new Map<string, (typeof plan.tasks)[number]>();
    for (const [index, task] of plan.tasks.entries()) {
      if (seen.has(task.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["tasks", index, "id"],
          message: `duplicate task id "${task.id}"`,
        });
      }
      seen.add(task.id);
      byID.set(task.id, task);
    }

    for (const [index, task] of plan.tasks.entries()) {
      const dependencies = task.dependsOn ?? [];
      const local = new Set<string>();
      for (const dependency of dependencies) {
        if (local.has(dependency)) {
          ctx.addIssue({
            code: "custom",
            path: ["tasks", index, "dependsOn"],
            message: `duplicate dependency "${dependency}"`,
          });
        }
        local.add(dependency);
        if (dependency === task.id) {
          ctx.addIssue({
            code: "custom",
            path: ["tasks", index, "dependsOn"],
            message: `task "${task.id}" cannot depend on itself`,
          });
        } else if (!byID.has(dependency)) {
          ctx.addIssue({
            code: "custom",
            path: ["tasks", index, "dependsOn"],
            message: `unknown dependency "${dependency}"`,
          });
        }
      }
    }

    const pending = new Set(plan.tasks.map((task) => task.id));
    const completed = new Set<string>();
    let progress = true;
    while (progress && pending.size > 0) {
      progress = false;
      for (const task of plan.tasks) {
        if (!pending.has(task.id)) continue;
        if ((task.dependsOn ?? []).every((dependency) => completed.has(dependency))) {
          pending.delete(task.id);
          completed.add(task.id);
          progress = true;
          break;
        }
      }
    }
    if (pending.size > 0) {
      const first = plan.tasks.find((task) => pending.has(task.id))!;
      ctx.addIssue({
        code: "custom",
        path: ["tasks", plan.tasks.indexOf(first), "dependsOn"],
        message: `task dependency cycle involving "${first.id}"`,
      });
    }
  });

export type TaskPlan = z.infer<typeof taskPlanSchema>;
export type Task = TaskPlan["tasks"][number];

/**
 * Returns tasks in stable topological order: dependencies before dependents,
 * otherwise preserving the plan's input order.
 */
export function orderTasks(plan: TaskPlan): Task[] {
  const remaining = [...plan.tasks];
  const completed = new Set<string>();
  const ordered: Task[] = [];
  while (remaining.length > 0) {
    const index = remaining.findIndex((task) =>
      (task.dependsOn ?? []).every((dependency) => completed.has(dependency)),
    );
    if (index === -1) {
      throw new Error("Task plan contains a dependency cycle");
    }
    const [task] = remaining.splice(index, 1);
    ordered.push(task!);
    completed.add(task!.id);
  }
  return ordered;
}
