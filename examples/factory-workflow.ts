import type { ZodType } from "zod";
import type { WorkflowDescriptor } from "../src/orchestration/workflow";

const reviewPrompt = (code: unknown) =>
  `Review the code:\n\n${String(code)}\n\nReply with a single JSON object with exactly these fields: "verdict" ("clean" or "changes_requested"), "summary" (a string), and "findings" (an array of strings). Either return the bare JSON object or put it in one fenced block, with nothing before or after it. Do not include any other code fences or JSON examples.`;

/**
 * The reference factory workflow; the caller supplies `defineWorkflow`, the
 * review schema and the verdict predicate from the package/module it uses.
 */
export function defineFactoryWorkflow(
  defineWorkflow: (workflow: WorkflowDescriptor) => WorkflowDescriptor,
  reviewSchema: ZodType,
  isCleanVerdict: (review: unknown) => boolean,
): WorkflowDescriptor {
  return defineWorkflow({
    id: "factory",
    description: "Architect -> Engineer -> (Review -> Fix)*",
    steps: [
      {
        id: "architect",
        agent: "architect",
        produces: { name: "plan" },
        prompt: ({ input }) => input.prompt,
      },
      {
        id: "engineer",
        agent: "engineer",
        consumes: ["plan"],
        produces: { name: "code" },
        prompt: ({ artifacts }) => `Implement this plan:\n\n${String(artifacts.plan)}`,
      },
      {
        id: "review",
        type: "loop",
        maxIterations: 3,
        until: ({ artifacts }) => isCleanVerdict(artifacts.review),
        steps: [
          {
            id: "review-code",
            agent: "reviewer",
            consumes: ["code"],
            produces: { name: "review", schema: reviewSchema },
            prompt: ({ artifacts }) => reviewPrompt(artifacts.code),
          },
          {
            id: "fix",
            agent: "engineer",
            when: ({ artifacts }) => !isCleanVerdict(artifacts.review),
            consumes: ["code", "review"],
            produces: { name: "code" },
            prompt: ({ artifacts }) =>
              `Address this review and update the code:\n\n${JSON.stringify(artifacts.review, null, 2)}`,
          },
        ],
      },
    ],
    output: ["code", "review"],
  });
}
