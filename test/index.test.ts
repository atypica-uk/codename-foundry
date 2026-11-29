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
      "defineTool",
      "loadAgents",
    ] as const) {
      expect(api[name]).toBeTypeOf("function");
    }
  });

  it("does not expose internal helpers", () => {
    for (const name of [
      "createHost",
      "adaptClientToHost",
      "Host",
      "HostSession",
      "RawEvent",
      "translateRawEvent",
      "normalizeError",
      "fromZodError",
      "parseFrontmatter",
      "parseAgentFile",
      "buildBridgePlan",
      "validateToolReferences",
      "createBridgePlugin",
      "BridgePlugin",
    ]) {
      expect((api as Record<string, unknown>)[name]).toBeUndefined();
    }
  });
});
