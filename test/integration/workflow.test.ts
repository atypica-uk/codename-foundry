import { describe, expect, it } from "vitest";
import { defineAgent } from "../../src/descriptors/agent";
import { createFoundry, type Foundry } from "../../src/runtime/foundry";
import { defineWorkflow } from "../../src/orchestration/workflow";
import { runWorkflow } from "../../src/orchestration/run";
import { integrationEnabled } from "./env";

const enabled = integrationEnabled();
const describeIntegration = enabled ? describe : describe.skip;

const MODEL = "deepseek/deepseek-v4.1-flash";

const modelPolicy = {
  tiers: {
    fast: { providerID: "openrouter", modelID: MODEL },
    balanced: { providerID: "openrouter", modelID: MODEL },
    powerful: { providerID: "openrouter", modelID: MODEL },
  },
  defaultTier: "balanced" as const,
};

async function withFoundry(run: (foundry: Foundry) => Promise<void>): Promise<void> {
  const agents = [
    defineAgent({ id: "producer", description: "Produces a word", system: "Reply with a single lowercase English word." }),
    defineAgent({
      id: "transformer",
      description: "Uppercases a word",
      system: "Reply with the input word converted to uppercase, and nothing else.",
    }),
  ];
  const foundry = await createFoundry({ modelPolicy, agents });
  try {
    await run(foundry);
  } finally {
    await foundry.close();
  }
}

describeIntegration("workflow (integration)", () => {
  it("runs a two-step workflow, passing an artifact between steps", async () => {
    const workflow = defineWorkflow({
      id: "produce-transform",
      steps: [
        { id: "produce", agent: "producer", produces: { name: "word" }, prompt: ({ input }) => input.prompt },
        {
          id: "transform",
          agent: "transformer",
          consumes: ["word"],
          produces: { name: "upper" },
          prompt: ({ artifacts }) => `Convert this word to uppercase: ${String(artifacts.word)}`,
        },
      ],
    });

    await withFoundry(async (foundry) => {
      const result = await runWorkflow(foundry, workflow, { prompt: "Reply with the word: hello" });
      expect(result.status).toBe("completed");
      expect(typeof result.artifacts.word).toBe("string");
      expect(typeof result.artifacts.upper).toBe("string");
      expect(result.output).toBe(result.artifacts.upper);
      const word = String(result.artifacts.word).trim().toUpperCase();
      const upper = String(result.artifacts.upper).trim().toUpperCase();
      expect(word.length).toBeGreaterThan(0);
      expect(upper).toContain(word);
    });
  });
});
