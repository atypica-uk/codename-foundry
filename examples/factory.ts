/**
 * Reference factory runner: runs Product -> Architect -> Engineer ->
 * (Review -> Verify, Security -> Verify -> Fix)* against a target directory,
 * looping until verified findings are exhausted (or maxIterations). Not part of
 * the core package; manual smoke test.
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
import { reviewSchema } from "./review.ts";
import { defineFactoryWorkflow } from "./factory-workflow.ts";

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

const factory = defineFactoryWorkflow(defineWorkflow, reviewSchema);

console.log(`target: ${targetArg}`);
console.log(`idea:   "${idea}"`);

const render = createRenderer({ verbose, write: (chunk) => process.stdout.write(chunk) });

const foundry = await createFoundry({ modelPolicy, agents });
try {
  for await (const event of streamWorkflow(foundry, factory, { prompt: idea, directory: targetArg })) {
    render(event);
    if (event.type === "workflow.failed") {
      process.exitCode = 1;
    } else if (event.type === "loop.completed" && event.loopID === "review" && !event.converged) {
      process.exitCode = 1;
    }
  }
} finally {
  await foundry.close();
}
