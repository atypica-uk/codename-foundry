import { describe, expect, it } from "vitest";
import * as api from "../src/index";

describe("public API", () => {
  it("exposes a version string", () => {
    expect(api.VERSION).toBeTypeOf("string");
  });

  it("exposes the core functions", () => {
    for (const name of [
      "createFoundry",
      "defineAgent",
      "defineConfig",
      "defineModelPolicy",
      "resolveModels",
      "defineTool",
      "loadAgents",
      "defineWorkflow",
      "runWorkflow",
      "streamWorkflow",
      "validateRepoCapture",
      "isRepoState",
      "validateBudget",
      "composeBudgets",
      "exceededDimension",
      "remainingBudget",
      "isBudgetExhausted",
    ] as const) {
      expect(api[name]).toBeTypeOf("function");
    }
  });

  it("does not expose internal helpers", () => {
    for (const name of [
      "createHost",
      "adaptClientToHost",
      "translateRawEvent",
      "normalizeError",
      "fromZodError",
      "parseFrontmatter",
      "parseAgentFile",
      "buildBridgePlan",
      "validateToolReferences",
      "createBridgePlugin",
      "parseArtifact",
    ]) {
      expect((api as Record<string, unknown>)[name]).toBeUndefined();
    }
  });
});
