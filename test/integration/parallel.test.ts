import { describe, expect, it } from "vitest";
import {
  createFoundry,
  defineAgent,
  defineModelPolicy,
  defineWorkflow,
  runWorkflow,
} from "../../src/index";
import { integrationEnabled } from "./env";

const describeIntegration = integrationEnabled() ? describe : describe.skip;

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

const reviewer = defineAgent({
  id: "reviewer",
  description: "Reviews code",
  system: "Review the requested code and produce a short list of findings.",
});

describeIntegration("parallel review panel (integration)", () => {
  it("runs independent reviewer branches and joins their artifacts", async () => {
    const workflow = defineWorkflow({
      id: "panel",
      steps: [
        { id: "seed", agent: "reviewer", produces: { name: "code" }, prompt: () => "Reply with exactly: const x = 1;" },
        { id: "panel", type: "parallel", steps: [
          { id: "correctness", agent: "reviewer", consumes: ["code"], produces: { name: "correctness" },
            prompt: ({ artifacts }) => `Review for correctness:\n${String(artifacts.code)}` },
          { id: "security", agent: "reviewer", consumes: ["code"], produces: { name: "security" },
            prompt: ({ artifacts }) => `Review for security:\n${String(artifacts.code)}` },
          { id: "simplicity", agent: "reviewer", consumes: ["code"], produces: { name: "simplicity" },
            prompt: ({ artifacts }) => `Review for simplicity:\n${String(artifacts.code)}` },
        ] },
      ],
      output: ["correctness", "security", "simplicity"],
    });

    const foundry = await createFoundry({ modelPolicy, agents: [reviewer] });
    try {
      const result = await runWorkflow(foundry, workflow, { prompt: "go" });
      expect(result.status).toBe("completed");
      expect(typeof result.artifacts.correctness).toBe("string");
      expect(typeof result.artifacts.security).toBe("string");
      expect(typeof result.artifacts.simplicity).toBe("string");
      expect(result.output).toEqual({
        correctness: expect.any(String),
        security: expect.any(String),
        simplicity: expect.any(String),
      });
    } finally {
      await foundry.close();
    }
  }, 300_000);
});
