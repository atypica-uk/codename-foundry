import { describe, expect, it } from "vitest";
import {
  resolvePlugins,
  type ResolvedPlugins,
} from "../../src/plugins/resolve";
import type {
  BrokeredTool,
  EventSink,
  FoundryPlugin,
  ProviderRoute,
} from "../../src/plugins/contract";
import { FoundryError } from "../../src/runtime/errors";

function sink(id: string): EventSink {
  return { id, onEvent() {} };
}

function plugin(id: string, overrides: Partial<FoundryPlugin> = {}): FoundryPlugin {
  return { id, apiVersion: 1, sinks: [sink(`${id}.sink`)], ...overrides };
}

function route(providerID: string): ProviderRoute {
  return {
    providerID,
    baseURL: "https://api.example.com/v1",
    modelPaths: ["/chat/completions"],
    auth: { type: "bearer" },
    credential: "key",
  };
}

function tool(name: string): BrokeredTool {
  return {
    name,
    description: "Look something up.",
    input: { type: "object" },
    execute: async () => ({ content: "ok" }),
  };
}

function expectInvalid(
  fn: () => unknown,
  pattern: RegExp,
  details?: Record<string, unknown>,
): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(FoundryError);
    expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    expect((error as Error).message).toMatch(pattern);
    if (details) expect((error as FoundryError).details).toMatchObject(details);
    return;
  }
  throw new Error("expected resolvePlugins to throw");
}

describe("resolvePlugins", () => {
  it("returns empty sections for no plugins", () => {
    const expected: ResolvedPlugins = {
      plugins: [],
      providerRoutes: [],
      brokeredTools: [],
      brokeredToolNames: [],
      sinks: [],
    };
    expect(resolvePlugins(undefined, { mode: "embedded" })).toEqual(expected);
    expect(resolvePlugins([], { mode: "isolated" })).toEqual(expected);
  });

  it("rejects duplicate plugin ids", () => {
    expectInvalid(
      () => resolvePlugins([plugin("atypica.one"), plugin("atypica.one")], { mode: "embedded" }),
      /duplicate plugin id/i,
    );
  });

  it("rejects duplicate sink ids across plugins", () => {
    expectInvalid(
      () =>
        resolvePlugins(
          [
            plugin("atypica.one", { sinks: [sink("shared")] }),
            plugin("atypica.two", { sinks: [sink("shared")] }),
          ],
          { mode: "embedded" },
        ),
      /duplicate sink id/i,
    );
  });

  it("rejects duplicate provider route ids", () => {
    expectInvalid(
      () =>
        resolvePlugins(
          [plugin("atypica.route", { sinks: undefined, providerRoutes: [route("custom"), route("custom")] })],
          { mode: "isolated" },
        ),
      /duplicate provider route/i,
    );
    expectInvalid(
      () =>
        resolvePlugins(
          [
            plugin("atypica.one", { sinks: undefined, providerRoutes: [route("custom")] }),
            plugin("atypica.two", { sinks: undefined, providerRoutes: [route("custom")] }),
          ],
          { mode: "isolated" },
        ),
      /duplicate provider route/i,
    );
  });

  it("rejects duplicate brokered tool names", () => {
    expectInvalid(
      () =>
        resolvePlugins(
          [
            plugin("atypica.one", { sinks: undefined, brokeredTools: [tool("lookup")] }),
            plugin("atypica.two", { sinks: undefined, brokeredTools: [tool("lookup")] }),
          ],
          { mode: "isolated" },
        ),
      /duplicate brokered tool/i,
    );
  });

  it("rejects a brokered tool that shadows a built-in", () => {
    for (const name of ["read", "shell", "webfetch", "patch"]) {
      expectInvalid(
        () =>
          resolvePlugins(
            [plugin("atypica.tool", { sinks: undefined, brokeredTools: [tool(name)] })],
            { mode: "isolated" },
          ),
        /shadow|built-in/i,
      );
    }
  });

  it("rejects a brokered tool that shadows a custom tool", () => {
    expectInvalid(
      () =>
        resolvePlugins(
          [plugin("atypica.tool", { sinks: undefined, brokeredTools: [tool("custom")] })],
          { mode: "isolated", customToolNames: ["custom"] },
        ),
      /shadow|custom/i,
    );
  });

  it("returns sinks in config order with the owning plugin id", () => {
    const result = resolvePlugins(
      [
        plugin("atypica.one", { sinks: [sink("first")] }),
        plugin("atypica.two", { sinks: [sink("second")] }),
      ],
      { mode: "embedded" },
    );
    expect(result.sinks.map((entry) => [entry.pluginID, entry.sink.id])).toEqual([
      ["atypica.one", "first"],
      ["atypica.two", "second"],
    ]);
  });

  it("rejects provider routes and brokered tools in embedded and client modes", () => {
    for (const mode of ["embedded", "client"] as const) {
      expectInvalid(
        () =>
          resolvePlugins(
            [plugin("atypica.route", { sinks: undefined, providerRoutes: [route("custom")] })],
            { mode },
          ),
        /isolated mode only/i,
        { plugin: "atypica.route", section: "providerRoutes", mode },
      );
      expectInvalid(
        () =>
          resolvePlugins(
            [plugin("atypica.tool", { sinks: undefined, brokeredTools: [tool("lookup")] })],
            { mode },
          ),
        /isolated mode only/i,
        { plugin: "atypica.tool", section: "brokeredTools", mode },
      );
    }
  });

  it("accepts provider routes in isolated mode", () => {
    const result = resolvePlugins(
      [plugin("atypica.route", { sinks: undefined, providerRoutes: [route("custom")] })],
      { mode: "isolated" },
    );

    expect(result.providerRoutes).toHaveLength(1);
    expect(result.providerRoutes[0]?.providerID).toBe("custom");
  });

  it("rejects brokered tools in isolated mode until #128", () => {
    expectInvalid(
      () =>
        resolvePlugins(
          [plugin("atypica.tool", { sinks: undefined, brokeredTools: [tool("lookup")] })],
          { mode: "isolated" },
        ),
      /not implemented|#128/i,
      { plugin: "atypica.tool", section: "brokeredTools", mode: "isolated" },
    );
  });

  it("accepts sinks in every mode", () => {
    for (const mode of ["embedded", "client", "isolated"] as const) {
      const result = resolvePlugins([plugin("atypica.sink")], { mode });
      expect(result.sinks).toHaveLength(1);
    }
  });

  it("rejects a malformed plugin through definePlugin", () => {
    expectInvalid(
      () =>
        resolvePlugins(
          [{ id: "atypica.bad", apiVersion: 1, sinks: [] }],
          { mode: "embedded" },
        ),
      /sink/i,
    );
  });
});
