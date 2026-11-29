/**
 * Reference factory runner: runs the Architect -> Engineer -> Reviewer workflow
 * against a target directory. Not part of the core package; manual smoke test.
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

const factory = defineWorkflow({
  id: "factory",
  description: "Architect -> Engineer -> Reviewer",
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
      produces: { name: "implementation" },
      prompt: ({ artifacts }) => `Implement this plan:\n\n${String(artifacts.plan)}`,
    },
    {
      id: "reviewer",
      agent: "reviewer",
      consumes: ["implementation"],
      produces: { name: "review" },
      prompt: ({ artifacts }) =>
        `Review the implementation in this directory. Engineer's summary:\n\n${String(artifacts.implementation)}`,
    },
  ],
  output: "review",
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
