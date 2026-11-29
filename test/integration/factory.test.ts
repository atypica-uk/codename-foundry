import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  createFoundry,
  defineModelPolicy,
  defineWorkflow,
  loadAgents,
  runWorkflow,
} from "../../src/index";
import { integrationEnabled } from "./env";

const agentsDir = fileURLToPath(new URL("../../agents", import.meta.url));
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

describeIntegration("factory workflow (integration)", () => {
  let dir: string | undefined;

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it(
    "runs architect -> engineer -> (review -> fix)* and writes files",
    async () => {
      dir = await mkdtemp(join(tmpdir(), "foundry-factory-"));
      const hasBlocking = (review: unknown) =>
        !String(review ?? "").toUpperCase().includes("STATUS: CLEAN");
      const agents = await loadAgents(agentsDir);
      const factory = defineWorkflow({
        id: "factory",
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
        const result = await runWorkflow(foundry, factory, {
          prompt: "Create a file named hello.txt containing the text 'hello world'.",
          directory: dir,
        });
        expect(result.status).toBe("completed");
        expect(typeof result.artifacts.review).toBe("string");
        expect(result.loops?.review?.iterations ?? 0).toBeGreaterThanOrEqual(1);
        const content = await readFile(join(dir, "hello.txt"), "utf8");
        expect(content.toLowerCase()).toContain("hello");
      } finally {
        await foundry.close();
      }
    },
    300_000,
  );
});
