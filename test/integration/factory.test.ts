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
import { defineFactoryWorkflow } from "../../examples/factory-workflow";
import { reviewSchema } from "../../examples/review";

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
    "runs product -> architect -> engineer -> (review -> verify, security -> verify -> fix)* and writes files",
    async () => {
      dir = await mkdtemp(join(tmpdir(), "foundry-factory-"));
      const agents = await loadAgents(agentsDir);
      const factory = defineFactoryWorkflow(defineWorkflow, reviewSchema);

      const foundry = await createFoundry({ modelPolicy, agents });
      try {
        const result = await runWorkflow(foundry, factory, {
          prompt: "Create a file named hello.txt containing the text 'hello world'.",
          directory: dir,
        });
        expect(result.status).toBe("completed");
        const review = result.artifacts.review as { verdict?: string };
        expect(["clean", "changes_requested"]).toContain(review.verdict);
        const verification = result.artifacts.verification as {
          mode?: string;
          confirmed?: string[];
          refuted?: string[];
        };
        expect(verification.mode).toBe("verify");
        expect(Array.isArray(verification.confirmed)).toBe(true);
        expect(Array.isArray(verification.refuted)).toBe(true);
        const security = result.artifacts.security as { verdict?: string };
        expect(["clean", "changes_requested"]).toContain(security.verdict);
        const securityVerification = result.artifacts["security-verification"] as {
          mode?: string;
          confirmed?: string[];
          refuted?: string[];
        };
        expect(securityVerification.mode).toBe("verify");
        expect(Array.isArray(securityVerification.confirmed)).toBe(true);
        expect(Array.isArray(securityVerification.refuted)).toBe(true);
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
