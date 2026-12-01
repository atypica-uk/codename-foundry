import type { WorkflowDescriptor } from "../src/orchestration/workflow";

const reviewPrompt = (code: unknown) =>
  `Review the code:\n\n${String(code)}\n\nEnd your reply with a final line containing only STATUS: CLEAN or only STATUS: CHANGES_REQUESTED, with no other text, formatting or punctuation.`;

/**
 * The reference factory workflow; the caller supplies `defineWorkflow` and the
 * verdict predicate from the package/module it uses.
 */
export function defineFactoryWorkflow(
  defineWorkflow: (workflow: WorkflowDescriptor) => WorkflowDescriptor,
  isCleanReview: (review: unknown) => boolean,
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
        until: ({ artifacts }) => isCleanReview(artifacts.review),
        steps: [
          {
            id: "review-code",
            agent: "reviewer",
            consumes: ["code"],
            produces: { name: "review" },
            prompt: ({ artifacts }) => reviewPrompt(artifacts.code),
          },
          {
            id: "fix",
            agent: "engineer",
            when: ({ artifacts }) => !isCleanReview(artifacts.review),
            consumes: ["code", "review"],
            produces: { name: "code" },
            prompt: ({ artifacts }) =>
              `Address this review and update the code:\n\n${String(artifacts.review)}`,
          },
        ],
      },
    ],
    output: ["code", "review"],
  });
}
