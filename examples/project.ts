/**
 * Reference project runner: runs Planner -> forEach(task): Engineer ->
 * (Review -> Verify -> Fix)* -> integration review and security audit against
 * a target directory.
 * Not part of the core package; manual smoke test.
 *
 * Usage: mise run project -- <targetDir> "<goal>" [--verbose]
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
import { defineProjectWorkflow } from "./project-workflow.ts";
import { projectExitCode } from "./project-result.ts";
import { taskPlanSchema } from "./task-plan.ts";

const agentsDir = fileURLToPath(new URL("../agents", import.meta.url));

const args = process.argv.slice(2);
const verbose =
  args.includes("--verbose") || args.includes("-v") || process.env.FOUNDRY_VERBOSE === "1";
const positional = args.filter((arg) => arg !== "--verbose" && arg !== "-v");
const [targetArg, ...goalParts] = positional;
const goal = goalParts.join(" ").trim();

if (!targetArg || !goal) {
  console.error('Usage: mise run project -- <targetDir> "<goal>" [--verbose]');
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
const project = defineProjectWorkflow(defineWorkflow, taskPlanSchema, reviewSchema);

console.log(`target: ${targetArg}`);
console.log(`goal:   "${goal}"`);

const render = createRenderer({ verbose, write: (chunk) => process.stdout.write(chunk) });
const foundry = await createFoundry({ modelPolicy, agents });
try {
  for await (const event of streamWorkflow(foundry, project, {
    prompt: goal,
    directory: targetArg,
  })) {
    render(event);
    if (event.type === "workflow.failed") {
      process.exitCode = 1;
    } else if (event.type === "workflow.completed") {
      process.exitCode = projectExitCode(event.result);
    }
  }
} finally {
  await foundry.close();
}
