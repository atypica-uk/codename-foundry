import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sourceRevision } from "../support/imageRevision";

describe("sourceRevision", () => {
  it("is deterministic and changes when host executor files change", () => {
    const root = mkdtempSync(join(tmpdir(), "foundry-image-revision-"));
    const isolated = join(root, "isolated");
    const host = join(root, "src/runtime/isolated");
    mkdirSync(isolated, { recursive: true });
    mkdirSync(host, { recursive: true });
    writeFileSync(join(isolated, "Dockerfile"), "FROM scratch\n");
    const hostFile = join(host, "container.ts");
    writeFileSync(hostFile, "export const value = 1;\n");

    try {
      const first = sourceRevision([isolated, host], root);
      const second = sourceRevision([isolated, host], root);
      expect(second).toBe(first);

      writeFileSync(hostFile, "export const value = 2;\n");
      expect(sourceRevision([isolated, host], root)).not.toBe(first);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("ignores editor and OS junk files", () => {
    const root = mkdtempSync(join(tmpdir(), "foundry-image-revision-"));
    const isolated = join(root, "isolated");
    mkdirSync(isolated, { recursive: true });
    writeFileSync(join(isolated, "Dockerfile"), "FROM scratch\n");

    try {
      const first = sourceRevision([isolated], root);
      writeFileSync(join(isolated, ".DS_Store"), "junk");
      writeFileSync(join(isolated, "Dockerfile.swp"), "junk");
      expect(sourceRevision([isolated], root)).toBe(first);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
