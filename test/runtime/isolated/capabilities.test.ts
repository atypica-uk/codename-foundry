import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FoundryError } from "../../../src/runtime/errors";
import {
  mapCapabilityRoot,
  mapCapabilitySet,
} from "../../../src/runtime/isolated/capabilities";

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

describe("mapCapabilityRoot", () => {
  let root: string;
  let workspace: string;
  let runDirectory: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "foundry-cap-map-")));
    workspace = path.join(root, "workspace");
    runDirectory = path.join(workspace, "run");
    mkdirSync(runDirectory, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("maps the run directory to its container path", () => {
    expect(mapCapabilityRoot(workspace, runDirectory, runDirectory)).toBe("/workspace/run");
  });

  it("maps the workspace root when the run directory is the workspace", () => {
    expect(mapCapabilityRoot(workspace, workspace, workspace)).toBe("/workspace");
  });

  it("maps an existing nested root", () => {
    const nested = path.join(runDirectory, "packages", "core");
    mkdirSync(nested, { recursive: true });

    expect(mapCapabilityRoot(workspace, runDirectory, nested)).toBe(
      "/workspace/run/packages/core",
    );
  });

  it("maps a missing leaf through its nearest existing ancestor", () => {
    mkdirSync(path.join(runDirectory, "src"));

    expect(
      mapCapabilityRoot(workspace, runDirectory, path.join(runDirectory, "src", "new", "deep")),
    ).toBe("/workspace/run/src/new/deep");
  });

  it("rejects a workspace sibling", () => {
    const outside = path.join(root, "outside");
    mkdirSync(outside);

    expectInvalid(() => mapCapabilityRoot(workspace, runDirectory, outside));
    expectInvalid(() => mapCapabilityRoot(workspace, runDirectory, workspace));
  });

  it("is safe against sibling path prefixes", () => {
    const sibling = path.join(workspace, "run-other");
    mkdirSync(sibling);

    expectInvalid(() => mapCapabilityRoot(workspace, runDirectory, sibling));
    expectInvalid(() =>
      mapCapabilityRoot(workspace, runDirectory, path.join(sibling, "nested")),
    );
  });

  it("rejects a symlink that escapes the run directory", () => {
    const outside = path.join(root, "outside");
    mkdirSync(outside);
    symlinkSync(outside, path.join(runDirectory, "escape"));

    expectInvalid(() =>
      mapCapabilityRoot(workspace, runDirectory, path.join(runDirectory, "escape", "file")),
    );
  });

  it("rejects a broken symlink instead of treating its name as missing", () => {
    symlinkSync(path.join(root, "missing-target"), path.join(runDirectory, "broken"));

    expectInvalid(() =>
      mapCapabilityRoot(workspace, runDirectory, path.join(runDirectory, "broken", "file")),
    );
  });

  it("resolves a symlink that stays inside the run directory", () => {
    const target = path.join(runDirectory, "target");
    mkdirSync(target);
    symlinkSync(target, path.join(runDirectory, "link"));

    expect(
      mapCapabilityRoot(workspace, runDirectory, path.join(runDirectory, "link", "file")),
    ).toBe("/workspace/run/target/file");
  });

  it("rejects relative roots", () => {
    expectInvalid(() => mapCapabilityRoot(workspace, runDirectory, "run"));
  });

  it("rejects an inaccessible run directory", () => {
    expectInvalid(() =>
      mapCapabilityRoot(workspace, path.join(workspace, "missing"), runDirectory),
    );
  });

  it("rejects a run directory outside the workspace", () => {
    const outsideRun = path.join(root, "outside-run");
    mkdirSync(outsideRun);

    expectInvalid(() => mapCapabilityRoot(workspace, outsideRun, outsideRun));
    expectInvalid(() =>
      mapCapabilityRoot(workspace, outsideRun, path.join(outsideRun, "nested")),
    );
  });

  it("rejects an ENOTDIR leaf under a regular file", () => {
    const file = path.join(runDirectory, "file");
    writeFileSync(file, "x");

    expectInvalid(() => mapCapabilityRoot(workspace, runDirectory, path.join(file, "child")));
    expect(mapCapabilityRoot(workspace, runDirectory, file)).toBe("/workspace/run/file");
  });

  it("names the rejected path in the error message", () => {
    const outside = path.join(root, "outside");
    mkdirSync(outside);

    expect(() =>
      mapCapabilityRoot(workspace, runDirectory, outside),
    ).toThrow(outside);
  });
});

describe("mapCapabilitySet", () => {
  let root: string;
  let workspace: string;
  let runDirectory: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "foundry-cap-set-")));
    workspace = path.join(root, "workspace");
    runDirectory = path.join(workspace, "run");
    mkdirSync(runDirectory, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("returns undefined for no capabilities", () => {
    expect(mapCapabilitySet(workspace, runDirectory, undefined)).toBeUndefined();
  });

  it("preserves an empty path list", () => {
    expect(mapCapabilitySet(workspace, runDirectory, { paths: [] })).toEqual({ paths: [] });
  });

  it("maps every root and preserves the other fields", () => {
    const nested = path.join(runDirectory, "src");
    mkdirSync(nested);

    expect(
      mapCapabilitySet(workspace, runDirectory, {
        tools: ["read"],
        paths: [runDirectory, nested, path.join(nested, "missing")],
        allowShell: false,
      }),
    ).toEqual({
      tools: ["read"],
      paths: ["/workspace/run", "/workspace/run/src", "/workspace/run/src/missing"],
      allowShell: false,
    });
  });

  it("leaves paths omitted when the capability omits them", () => {
    expect(mapCapabilitySet(workspace, runDirectory, { allowShell: true })).toEqual({
      allowShell: true,
    });
  });
});
