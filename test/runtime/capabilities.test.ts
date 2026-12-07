import { describe, expect, it } from "vitest";
import {
  KNOWN_TOOLS,
  intersectCapabilities,
  validateCapabilities,
  type CapabilitySet,
} from "../../src/runtime/capabilities";
import { FoundryError } from "../../src/runtime/errors";

function expectInvalid(fn: () => unknown): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(FoundryError);
    expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    return;
  }
  throw new Error("expected INVALID_DESCRIPTOR");
}

describe("KNOWN_TOOLS", () => {
  it("lists the phase-1 file, search and shell tools", () => {
    expect(KNOWN_TOOLS).toEqual(["read", "write", "edit", "glob", "grep", "shell", "patch", "cd"]);
  });
});

describe("validateCapabilities", () => {
  it("accepts a full capability set", () => {
    const input = {
      tools: ["read", "write", "shell"],
      paths: ["/workspace/project", "/workspace/project/src"],
      allowShell: false,
    };
    expect(validateCapabilities(input)).toEqual(input);
  });

  it("accepts an empty object as the baseline", () => {
    expect(validateCapabilities({})).toEqual({});
  });

  it("accepts explicit empty arrays as deny-all", () => {
    expect(validateCapabilities({ tools: [], paths: [] })).toEqual({ tools: [], paths: [] });
  });

  it("accepts known tools that the manifest may later filter out", () => {
    expect(validateCapabilities({ tools: ["patch", "cd"] })).toEqual({ tools: ["patch", "cd"] });
  });

  it("accepts configured brokered names only with knownTools", () => {
    expect(
      validateCapabilities({ tools: ["lookup"] }, { knownTools: ["lookup"] }),
    ).toEqual({ tools: ["lookup"] });
    expect(
      validateCapabilities({ tools: ["read", "lookup"] }, { knownTools: ["lookup"] }),
    ).toEqual({ tools: ["read", "lookup"] });
    expectInvalid(() => validateCapabilities({ tools: ["lookup"] }));
    expectInvalid(() => validateCapabilities({ tools: ["lookup"] }, { knownTools: ["other"] }));
    expect(KNOWN_TOOLS).not.toContain("lookup");
  });

  it("rejects non-object inputs", () => {
    for (const input of [undefined, null, "read", 42, true, [], ["read"]]) {
      expectInvalid(() => validateCapabilities(input));
    }
  });

  it("rejects unknown keys", () => {
    expectInvalid(() => validateCapabilities({ network: ["webfetch"] }));
    expectInvalid(() => validateCapabilities({ tools: ["read"], extra: true }));
  });

  it("rejects unknown tool names and network tools", () => {
    expectInvalid(() => validateCapabilities({ tools: ["nope"] }));
    expectInvalid(() => validateCapabilities({ tools: ["webfetch"] }));
    expectInvalid(() => validateCapabilities({ tools: ["mcp__server__tool"] }));
  });

  it("rejects non-string and empty tool entries", () => {
    expectInvalid(() => validateCapabilities({ tools: [""] }));
    expectInvalid(() => validateCapabilities({ tools: [1] }));
    expectInvalid(() => validateCapabilities({ tools: ["read", null] }));
  });

  it("rejects a non-boolean allowShell", () => {
    expectInvalid(() => validateCapabilities({ allowShell: "false" }));
    expectInvalid(() => validateCapabilities({ allowShell: 0 }));
  });

  it("rejects relative paths", () => {
    expectInvalid(() => validateCapabilities({ paths: ["workspace"] }));
    expectInvalid(() => validateCapabilities({ paths: ["./workspace"] }));
  });

  it("rejects traversal segments and null bytes in paths", () => {
    expectInvalid(() => validateCapabilities({ paths: ["/workspace/../etc"] }));
    expectInvalid(() => validateCapabilities({ paths: ["/workspace/.."] }));
    expectInvalid(() => validateCapabilities({ paths: ["/workspace/a\0b"] }));
  });

  it("rejects non-string and empty path entries", () => {
    expectInvalid(() => validateCapabilities({ paths: [""] }));
    expectInvalid(() => validateCapabilities({ paths: [1] }));
  });

  it("rejects class instances and promises that are not capability shapes", () => {
    class Caps {
      tools = ["read"];
    }
    expectInvalid(() => validateCapabilities(new Caps()));
    expectInvalid(() => validateCapabilities(Promise.resolve({ tools: ["read"] })));
  });
});

describe("intersectCapabilities", () => {
  it("returns undefined when both sides are omitted", () => {
    expect(intersectCapabilities(undefined, undefined)).toBeUndefined();
  });

  it("returns the specified side when the other is omitted", () => {
    const caps: CapabilitySet = { tools: ["read"], paths: ["/workspace"], allowShell: false };
    expect(intersectCapabilities(caps, undefined)).toEqual(caps);
    expect(intersectCapabilities(undefined, caps)).toEqual(caps);
  });

  it("intersects tools by membership", () => {
    expect(
      intersectCapabilities(
        { tools: ["read", "write", "edit"] },
        { tools: ["write", "edit", "glob"] },
      ),
    ).toEqual({ tools: ["write", "edit"] });
  });

  it("keeps an empty tool set empty (deny all)", () => {
    expect(intersectCapabilities({ tools: [] }, { tools: ["read"] })).toEqual({ tools: [] });
    expect(intersectCapabilities({ tools: ["read"] }, { tools: [] })).toEqual({ tools: [] });
  });

  it("keeps the nested path root", () => {
    expect(
      intersectCapabilities({ paths: ["/workspace/project"] }, { paths: ["/workspace/project/src"] }),
    ).toEqual({ paths: ["/workspace/project/src"] });
    expect(
      intersectCapabilities({ paths: ["/workspace/project/src"] }, { paths: ["/workspace/project"] }),
    ).toEqual({ paths: ["/workspace/project/src"] });
  });

  it("returns an empty path set for disjoint roots (deny all)", () => {
    expect(intersectCapabilities({ paths: ["/workspace/a"] }, { paths: ["/workspace/b"] })).toEqual({
      paths: [],
    });
    expect(
      intersectCapabilities(
        { paths: ["/workspace/a", "/workspace/b"] },
        { paths: ["/workspace/c", "/workspace/d"] },
      ),
    ).toEqual({ paths: [] });
  });

  it("prunes redundant descendants when intersecting multiple roots", () => {
    expect(
      intersectCapabilities(
        { paths: ["/workspace/a", "/workspace/b", "/workspace/c"] },
        { paths: ["/workspace/b", "/workspace/b/nested", "/workspace"] },
      ),
    ).toEqual({ paths: ["/workspace/a", "/workspace/b", "/workspace/c"] });
  });

  it("preserves the union of roots that each source allows", () => {
    expect(
      intersectCapabilities(
        { paths: ["/w/a", "/w/b"] },
        { paths: ["/w/a/nested", "/w"] },
      ),
    ).toEqual({ paths: ["/w/a", "/w/b"] });
  });

  it("keeps an empty path set empty (deny all)", () => {
    expect(intersectCapabilities({ paths: [] }, { paths: ["/workspace"] })).toEqual({ paths: [] });
    expect(intersectCapabilities({ paths: ["/workspace"] }, { paths: [] })).toEqual({ paths: [] });
  });

  it("does not treat a sibling prefix as containment", () => {
    expect(intersectCapabilities({ paths: ["/workspace/a"] }, { paths: ["/workspace/ab"] })).toEqual({
      paths: [],
    });
    expect(
      intersectCapabilities(
        { paths: ["/workspace/a", "/workspace/ab"] },
        { paths: ["/workspace/a", "/workspace/abc"] },
      ),
    ).toEqual({ paths: ["/workspace/a"] });
  });

  it("leaves paths unconstrained when only one side specifies them", () => {
    expect(intersectCapabilities({ paths: ["/workspace/a"] }, { tools: ["read"] })).toEqual({
      paths: ["/workspace/a"],
      tools: ["read"],
    });
  });

  it("lets allowShell false win and keeps true when the other side is silent", () => {
    expect(intersectCapabilities({ allowShell: false }, { allowShell: true })).toEqual({
      allowShell: false,
    });
    expect(intersectCapabilities({ allowShell: true }, { allowShell: false })).toEqual({
      allowShell: false,
    });
    expect(intersectCapabilities({ allowShell: true }, {})).toEqual({ allowShell: true });
  });

  it("combines every field", () => {
    expect(
      intersectCapabilities(
        {
          tools: ["read", "write", "shell"],
          paths: ["/workspace/project"],
          allowShell: true,
        },
        {
          tools: ["read", "write"],
          paths: ["/workspace/project/src"],
          allowShell: false,
        },
      ),
    ).toEqual({ tools: ["read", "write"], paths: ["/workspace/project/src"], allowShell: false });
  });
});
