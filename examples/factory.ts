/**
 * Reference factory runner: runs Architect -> Engineer -> (Review -> Fix)* against
 * a target directory, looping until the reviewer reports clean (or maxIterations).
 * Not part of the core package; manual smoke test.
 *
 * Usage: mise run factory -- <targetDir> "<idea>" [--verbose]
 */
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  createFoundry,
  defineModelPolicy,
  defineWorkflow,
  loadAgents,
  streamWorkflow,
} from "../dist/index.js";
import { createRenderer } from "./render.ts";

const agentsDir = fileURLToPath(new URL("../agents", import.meta.url));

const args = process.argv.slice(2);
const verbose = args.includes("--verbose") || args.includes("-v") || process.env.FOUNDRY_VERBOSE === "1";
const positional = args.filter((arg) => arg !== "--verbose" && arg !== "-v");
const [targetArg, ...ideaParts] = positional;
const idea = ideaParts.join(" ").trim();

if (!targetArg || !idea) {
  console.error('Usage: mise run factory -- <targetDir> "<idea>" [--verbose]');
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

console.log(`target: ${targetArg}`);
console.log(`idea:   "${idea}"`);

const render = createRenderer({ verbose, write: (chunk) => process.stdout.write(chunk) });

const foundry = await createFoundry({ modelPolicy, agents });
try {
  for await (const event of streamWorkflow(foundry, factory, { prompt: idea, directory: targetArg })) {
    render(event);
  }
} finally {
  await foundry.close();
}
