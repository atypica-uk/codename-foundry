/**
 * Manual example / smoke-test script for @atypica/foundry.
 *
 * NOT part of the automated test suite and NOT run in CI. It exists so we can
 * exercise the full stack end-to-end — embedded OpenCode host -> agents ->
 * workflow -> streaming events -> final result — against a real model as the
 * foundation evolves. Keep it as a living smoke test; update it when the public
 * API changes so it stays a reliable manual check.
 *
 * Run it with:
 *   mise run example                                        # builds, then runs
 *   node --env-file-if-exists=.env examples/run.ts "idea"   # custom idea
 *
 * Requires OPENROUTER_API_KEY (from .env or the environment). Imports from the
 * built `dist/`, so build first (the `example` mise task does this for you).
 * A full 3-step run takes a couple of minutes because each step is a real model
 * call; that is expected, not a hang.
 */
import {
  createFoundry,
  defineAgent,
  defineModelPolicy,
  defineWorkflow,
  streamWorkflow,
} from "../dist/index.js";

const MODEL = "deepseek/deepseek-v4.1-flash";

if (!process.env.OPENROUTER_API_KEY) {
  console.error(
    "OPENROUTER_API_KEY is not set. Put it in .env (loaded by `mise run example`) or export it.",
  );
  process.exit(1);
}

const modelPolicy = defineModelPolicy({
  tiers: {
    fast: { providerID: "openrouter", modelID: MODEL },
    balanced: { providerID: "openrouter", modelID: MODEL },
    powerful: { providerID: "openrouter", modelID: MODEL },
  },
  defaultTier: "balanced",
});

const architect = defineAgent({
  id: "architect",
  description: "Turns an idea into a concise design plan",
  system:
    "You are an architect. Given an idea, produce a short, concrete design plan as 3-5 bullet points. Be concise.",
  model: { tier: "powerful" },
});

const engineer = defineAgent({
  id: "engineer",
  description: "Implements a plan as code",
  system:
    "You are an engineer. Given a plan, output a short, self-contained TypeScript implementation (about 15-25 lines). Output code only, no commentary.",
  model: { tier: "balanced" },
});

const reviewer = defineAgent({
  id: "reviewer",
  description: "Reviews code for correctness",
  system:
    "You are a code reviewer. Review the given code for correctness and list 2-3 concrete issues or improvements. Be concise.",
  model: { tier: "powerful" },
});

const workflow = defineWorkflow({
  id: "design-build-review",
  description: "Architect -> Engineer -> Reviewer",
  steps: [
    {
      id: "design",
      agent: "architect",
      produces: { name: "plan" },
      prompt: ({ input }) => input.prompt,
    },
    {
      id: "build",
      agent: "engineer",
      consumes: ["plan"],
      produces: { name: "code" },
      prompt: ({ artifacts }) => `Plan:\n${String(artifacts.plan)}\n\nImplement this plan.`,
    },
    {
      id: "review",
      agent: "reviewer",
      consumes: ["code"],
      produces: { name: "findings" },
      prompt: ({ artifacts }) => `Code:\n${String(artifacts.code)}\n\nReview this code.`,
    },
  ],
  output: "findings",
});

const idea =
  process.argv.slice(2).join(" ") ||
  "A tiny CLI that converts temperatures between Celsius and Fahrenheit";

console.log(`Idea: ${idea}\n`);

const foundry = await createFoundry({
  modelPolicy,
  agents: [architect, engineer, reviewer],
});

try {
  for await (const event of streamWorkflow(foundry, workflow, { prompt: idea })) {
    switch (event.type) {
      case "workflow.started":
        console.log(`[workflow] ${event.workflowID} started`);
        break;
      case "step.started":
        console.log(`\n[step] ${event.stepID} (${event.agentID})`);
        break;
      case "step.event":
        if (event.event.type === "text.delta") process.stdout.write(event.event.text);
        break;
      case "step.completed":
        console.log(`\n[step] ${event.stepID} -> artifact "${event.artifact.name}"`);
        break;
      case "step.failed":
        console.error(`\n[step] ${event.stepID} failed: ${event.error.message}`);
        break;
      case "workflow.completed":
        console.log(`\n[workflow] ${event.result.status}`);
        break;
      case "workflow.failed":
        console.error(`\n[workflow] failed: ${event.error.message}`);
        break;
    }
  }
} finally {
  await foundry.close();
}
