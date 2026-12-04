/**
 * Manual example: run Foundry against a local Ollama model.
 *
 * NOT part of the automated test suite and NOT run in CI. It runs a writer
 * agent and a harness-run command gate against a model served by Ollama, so it
 * is a live end-to-end check with no cloud credentials.
 *
 * Run it with:
 *   mise run example-ollama
 *   FOUNDRY_OLLAMA_MODEL=qwen3-coder:latest mise run example-ollama
 *
 * Requires Ollama running locally and the model pulled (`ollama pull
 * qwen3-coder`). The model should support tool calling; a full run can take a
 * few minutes on a small local model.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFoundry,
  defineAgent,
  defineModelPolicy,
  defineWorkflow,
  runWorkflow,
} from "../dist/index.js";

const providerID = process.env.FOUNDRY_OLLAMA_PROVIDER ?? "ollama";
const modelID = process.env.FOUNDRY_OLLAMA_MODEL ?? "qwen3-coder:latest";
const model = { providerID, modelID };

const modelPolicy = defineModelPolicy({
  tiers: { fast: model, balanced: model, powerful: model },
  defaultTier: "fast",
});

const writer = defineAgent({
  id: "writer",
  description: "Writes a file with the write tool",
  system: "You are a precise file writer. Use the write tool exactly once and then stop.",
  tools: ["write"],
  mode: "primary",
});

const workflow = defineWorkflow({
  id: "ollama-smoke",
  description: "Write a file, then verify it with a harness-run command",
  steps: [
    {
      id: "write",
      agent: "writer",
      produces: { name: "write" },
      prompt: () =>
        "Use the write tool to create a file named hello.txt with exactly this content: hello from foundry",
    },
    {
      id: "check",
      type: "command",
      command: process.execPath,
      args: [
        "-e",
        [
          "const fs = require('fs');",
          "const text = fs.readFileSync('hello.txt', 'utf8');",
          "if (!text.includes('hello from foundry')) process.exit(3);",
          "process.stdout.write(text);",
        ].join(""),
      ],
      produces: { name: "check" },
    },
  ],
  output: ["write", "check"],
});

const directory = mkdtempSync(join(tmpdir(), "foundry-ollama-"));
console.log(`model:     ${providerID}/${modelID}`);
console.log(`directory: ${directory}`);
console.log("Running a live writer step and a harness-run command gate...\n");

let foundry: Awaited<ReturnType<typeof createFoundry>> | undefined;

try {
  foundry = await createFoundry({
    modelPolicy,
    agents: [writer],
    retry: { attempts: 1 },
  });
  const result = await runWorkflow(foundry, workflow, {
    prompt: "Write the local-model smoke file.",
    directory,
  });
  const check = result.artifacts.check as {
    exitCode: number | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
  };
  console.log(
    JSON.stringify(
      {
        status: result.status,
        usage: result.usage,
        check,
      },
      null,
      2,
    ),
  );
  console.log(`hello.txt: ${readFileSync(join(directory, "hello.txt"), "utf8")}`);
} catch (error) {
  console.error("Live run failed:", error);
  process.exitCode = 1;
} finally {
  try {
    await foundry?.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
