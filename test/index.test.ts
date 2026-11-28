import { describe, expect, it } from "vitest";
import {
  VERSION,
  createFoundry,
  defineAgent,
  defineConfig,
  defineModelPolicy,
  defineTool,
  loadAgents,
} from "../src/index";

describe("public API", () => {
  it("exposes a version string", () => {
    expect(VERSION).toBeTypeOf("string");
  });

  it("exposes the core functions", () => {
    for (const fn of [createFoundry, defineAgent, defineConfig, defineModelPolicy, defineTool, loadAgents]) {
      expect(fn).toBeTypeOf("function");
    }
  });
});
