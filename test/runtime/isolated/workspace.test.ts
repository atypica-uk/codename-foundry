import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FoundryError } from "../../../src/runtime/errors";
import { mapWorkspacePath } from "../../../src/runtime/isolated/workspace";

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

describe("mapWorkspacePath", () => {
  let root: string;
  let workspace: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "foundry-map-")));
    workspace = path.join(root, "workspace");
    mkdirSync(workspace);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("maps the workspace root", () => {
    expect(mapWorkspacePath(workspace, workspace)).toBe("/workspace");
  });

  it("maps a direct subdirectory", () => {
    const child = path.join(workspace, "project");
    mkdirSync(child);
    expect(mapWorkspacePath(workspace, child)).toBe("/workspace/project");
  });

  it("maps nested directories and dot segments", () => {
    const nested = path.join(workspace, "a", "b");
    mkdirSync(nested, { recursive: true });

    expect(mapWorkspacePath(workspace, nested)).toBe("/workspace/a/b");
    expect(mapWorkspacePath(workspace, path.join(workspace, "a", "..", "a", "."))).toBe(
      "/workspace/a",
    );
    expect(mapWorkspacePath(workspace, path.join(workspace, "a", ".."))).toBe("/workspace");
  });

  it("rejects directories outside the workspace", () => {
    const outside = path.join(root, "outside");
    mkdirSync(outside);

    expectInvalid(() => mapWorkspacePath(workspace, outside));
    expectInvalid(() => mapWorkspacePath(workspace, path.join(workspace, "..")));
  });

  it("is safe against sibling path prefixes", () => {
    const sibling = path.join(root, "workspace-other");
    mkdirSync(sibling);

    expectInvalid(() => mapWorkspacePath(workspace, sibling));
  });

  it("rejects missing and non-directory paths", () => {
    const file = path.join(workspace, "file");
    writeFileSync(file, "x");

    expectInvalid(() => mapWorkspacePath(workspace, path.join(workspace, "missing")));
    expectInvalid(() => mapWorkspacePath(workspace, file));
  });

  it("names the inaccessible path in error messages", () => {
    const missingWorkspace = path.join(root, "missing-workspace");
    const missingDirectory = path.join(workspace, "missing-directory");

    expect(() => mapWorkspacePath(missingWorkspace, workspace)).toThrow(missingWorkspace);
    expect(() => mapWorkspacePath(workspace, missingDirectory)).toThrow(missingDirectory);
  });

  it("maps directories under a symlinked parent", () => {
    const target = path.join(root, "real");
    const child = path.join(target, "child");
    const nested = path.join(child, "nested");
    mkdirSync(nested, { recursive: true });
    const link = path.join(root, "link");
    symlinkSync(target, link);

    expect(mapWorkspacePath(path.join(link, "child"), nested)).toBe("/workspace/nested");
  });

  it("resolves symlinks that stay inside the workspace", () => {
    const target = path.join(workspace, "target");
    mkdirSync(target);
    const link = path.join(workspace, "link");
    symlinkSync(target, link);

    expect(mapWorkspacePath(workspace, link)).toBe("/workspace/target");
  });

  it("rejects symlinks that escape the workspace", () => {
    const outside = path.join(root, "outside");
    mkdirSync(outside);
    const link = path.join(workspace, "escape");
    symlinkSync(outside, link);

    expectInvalid(() => mapWorkspacePath(workspace, link));
  });
});
