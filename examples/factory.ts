/**
 * Reference factory runner: runs Architect -> Engineer -> (Review -> Fix)* against
 * a target directory, looping until the reviewer reports clean (or maxIterations).
 * Not part of the core package; manual smoke test.
 *
 * Usage: mise run factory -- <targetDir> "<idea>"
 */
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  createFoundry,
  defineModelPolicy,
  defineWorkflow,
  loadAgents,
  runWorkflow,
} from "../dist/index.js";

const agentsDir = fileURLToPath(new URL("../agents", import.meta.url));

const [targetArg, ...ideaParts] = process.argv.slice(2);
const idea = ideaParts.join(" ").trim();

if (!targetArg || !idea) {
  console.error('Usage: mise run factory -- <targetDir> "<idea>"');
  process.exit(1);
}

await mkdir(targetArg, { recursive: true });

const provider = process.env.FOUNDRY_PROVIDER ?? "openrouter";
const model = process.env.FOUNDRY_MODEL ?? "deepseek/deepseek-v4.1-flash";

const modelPolicy = defineModelPolicy({
  tiers: {
    fast: { providerID: provider, modelID: model },
    balanced: { providerID: provider, modelID: model },
    powerful: { providerID: provider, modelID: model },
  },
  defaultTier: "balanced",
});

const agents = await loadAgents(agentsDir);

const hasBlocking = (review: unknown) =>
  !String(review ?? "").toUpperCase().includes("STATUS: CLEAN");

const factory = defineWorkflow({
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
      until: ({ artifacts }) => !hasBlocking(artifacts.review),
      steps: [
        {
          id: "review-code",
          agent: "reviewer",
          consumes: ["code"],
          produces: { name: "review" },
          prompt: ({ artifacts }) =>
            `Review the code:\n\n${String(artifacts.code)}\n\nEnd your reply with a line: STATUS: CLEAN or STATUS: CHANGES_REQUESTED.`,
        },
        {
          id: "fix",
          agent: "engineer",
          when: ({ artifacts }) => hasBlocking(artifacts.review),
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

const foundry = await createFoundry({ modelPolicy, agents });
try {
  const result = await runWorkflow(foundry, factory, { prompt: idea, directory: targetArg });
  console.log(`\nStatus: ${result.status}`);
  console.log(`Artifacts: ${Object.keys(result.artifacts).join(", ")}`);
  console.log("\n--- Review ---\n");
  console.log(String(result.artifacts.review ?? ""));
} finally {
  await foundry.close();
}
