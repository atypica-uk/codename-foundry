import { describe, expect, it } from "vitest";
import { PLUGIN_API_VERSION, type EventSink, type FoundryPlugin } from "../../src/plugins/contract";
import { definePlugin } from "../../src/plugins/definePlugin";
import { FoundryError } from "../../src/runtime/errors";

function sink(overrides: Partial<EventSink> = {}): EventSink {
  return { id: "s", onEvent() {}, ...overrides };
}

function plugin(overrides: Partial<FoundryPlugin> = {}): FoundryPlugin {
  return { id: "atypica.test", apiVersion: 1, sinks: [sink()], ...overrides };
}

function expectInvalid(fn: () => unknown, pattern?: RegExp): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(FoundryError);
    expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    if (pattern) expect((error as Error).message).toMatch(pattern);
    return;
  }
  throw new Error("expected definePlugin to throw");
}

describe("plugin contract", () => {
  it("exposes contract version 1", () => {
    expect(PLUGIN_API_VERSION).toBe(1);
  });

  it("returns the same plugin object", () => {
    const input = plugin();
    expect(definePlugin(input)).toBe(input);
  });

  it("accepts a minimal sinks-only plugin", () => {
    expect(() => definePlugin(plugin())).not.toThrow();
  });

  it("rejects a missing or empty id", () => {
    expectInvalid(() => definePlugin(plugin({ id: "" })), /id/);
    expectInvalid(() => definePlugin(plugin({ id: "Bad ID" })), /id/);
  });

  it("rejects an unknown apiVersion", () => {
    expectInvalid(
      () => definePlugin({ ...plugin(), apiVersion: 2 } as unknown as FoundryPlugin),
      /apiVersion/,
    );
  });

  it("rejects a plugin with no declared section", () => {
    expectInvalid(() => definePlugin({ id: "atypica.test", apiVersion: 1 }), /section/);
  });

  it("rejects an empty section", () => {
    expectInvalid(() => definePlugin(plugin({ sinks: [] })), /sink/);
  });

  it("rejects duplicate sink ids within a plugin", () => {
    expectInvalid(
      () => definePlugin(plugin({ sinks: [sink({ id: "dup" }), sink({ id: "dup" })] })),
      /duplicate|dup/i,
    );
  });

  it("rejects a sink without onEvent", () => {
    expectInvalid(
      () =>
        definePlugin(
          plugin({ sinks: [{ id: "s" } as unknown as EventSink] }),
        ),
      /onEvent/,
    );
  });

  it("rejects an unknown sink scope", () => {
    expectInvalid(
      () =>
        definePlugin(
          plugin({ sinks: [sink({ scopes: ["nope"] as unknown as EventSink["scopes"] })] }),
        ),
      /scope/,
    );
  });

  it("rejects a non-string sink type filter", () => {
    expectInvalid(
      () =>
        definePlugin(
          plugin({ sinks: [sink({ types: [1 as unknown as string] })] }),
        ),
      /type/,
    );
  });

  it("rejects unknown plugin keys", () => {
    expectInvalid(
      () => definePlugin({ ...plugin(), extra: true } as unknown as FoundryPlugin),
      /unknown|extra/i,
    );
  });

  it("rejects unknown sink keys", () => {
    expectInvalid(
      () =>
        definePlugin(
          plugin({ sinks: [{ ...sink(), extra: true } as unknown as EventSink] }),
        ),
      /unknown|extra/i,
    );
  });
});
