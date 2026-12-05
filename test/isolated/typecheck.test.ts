import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CONTROL_CAPTURE_TIMEOUT_MS } from "../../isolated/src/control";
import {
  MAX_SESSION_ID_LENGTH,
  SESSION_ID_PATTERN,
  isValidSessionID,
} from "../../isolated/src/capabilityState";
import type {
  RepoCapture as ImageRepoCapture,
  RepoState as ImageRepoState,
} from "../../isolated/src/repoCapture";
import {
  CONTROL_MAX_SESSION_ID_LENGTH,
  CONTROL_SESSION_ID_PATTERN,
  isValidControlSessionID,
} from "../../src/runtime/isolated/controlClient";
import { DEFAULT_CAPTURE_TIMEOUT_MS } from "../../src/runtime/isolated/controlClient";
import type { RepoCapture as HostRepoCapture, RepoState as HostRepoState } from "../../src/runtime/repoState";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const isolated = join(repoRoot, "isolated");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const file = join(directory, entry);
    return statSync(file).isDirectory() ? sourceFiles(file) : [file];
  });
}

describe("isolated typecheck configuration", () => {
  it("covers the isolated source tree", () => {
    const tsconfig = JSON.parse(readFileSync(join(isolated, "tsconfig.json"), "utf8")) as {
      include: string[];
      compilerOptions: { rootDir: string; outDir: string };
    };
    const files = sourceFiles(join(isolated, "src"))
      .filter((file) => file.endsWith(".ts"))
      .map((file) => relative(join(isolated, "src"), file));

    expect(tsconfig.include).toContain("src/**/*.ts");
    expect(tsconfig.compilerOptions.rootDir).toBe("src");
    expect(tsconfig.compilerOptions.outDir).toBe("dist");
    expect(files).toEqual(expect.arrayContaining(["guard/index.ts", "guard/policy.ts"]));
  });

  it("adds the isolated typecheck and build tasks", () => {
    const mise = readFileSync(join(repoRoot, "mise.toml"), "utf8");
    const typecheck = /\[tasks\.typecheck-isolated\]\nrun = "([^"]+)"/.exec(mise)?.[1];
    const build = /\[tasks\.build-isolated\]\nrun = "([^"]+)"/.exec(mise)?.[1];

    expect(typecheck).toContain("tsc -p isolated/tsconfig.json");
    expect(typecheck).toContain("--noEmit");
    expect(build).toContain("tsc -p isolated/tsconfig.json");
    expect(build).toContain("isolated/src/guard/package.json");
    expect(build).toContain("isolated/dist/guard/package.json");
    expect(build).toContain("isolated/src/plugins/guard/package.json");
    expect(build).toContain("isolated/src/plugins/guard/index.js");
  });

  it("keeps the guard package entry pointed at the built module", () => {
    const manifest = JSON.parse(
      readFileSync(join(isolated, "src/plugins/guard/package.json"), "utf8"),
    ) as { exports: Record<string, string> };
    const shim = readFileSync(join(isolated, "src/plugins/guard/index.js"), "utf8");

    expect(manifest.exports["."]).toBe("./index.js");
    expect(shim).toContain("../../guard/index.js");
  });

  it("keeps host and image repo-capture contracts in lockstep", () => {
    const hostToImage: ImageRepoState = {} as HostRepoState;
    const imageToHost: HostRepoState = {} as ImageRepoState;
    const hostCaptureToImage: ImageRepoCapture = "all" as HostRepoCapture;
    const imageCaptureToHost: HostRepoCapture = "all" as ImageRepoCapture;
    expect([hostToImage, imageToHost, hostCaptureToImage, imageCaptureToHost]).toHaveLength(4);
    expect(DEFAULT_CAPTURE_TIMEOUT_MS).toBe(CONTROL_CAPTURE_TIMEOUT_MS);
  });

  it("keeps the session-id protocol vector in lockstep", () => {
    expect(CONTROL_MAX_SESSION_ID_LENGTH).toBe(MAX_SESSION_ID_LENGTH);
    expect(CONTROL_SESSION_ID_PATTERN.source).toBe(SESSION_ID_PATTERN.source);
    expect(CONTROL_SESSION_ID_PATTERN.flags).toBe(SESSION_ID_PATTERN.flags);
    for (const value of ["abc", "a-b_1", "", "a/b", "a.b", "a".repeat(128), "a".repeat(129)]) {
      expect(isValidControlSessionID(value), value).toBe(isValidSessionID(value));
    }
  });
});
