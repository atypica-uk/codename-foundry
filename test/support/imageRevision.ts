import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const IGNORED_DIRECTORIES = new Set(["node_modules", "dist", ".git"]);
const IGNORED_FILES = new Set([".DS_Store"]);

function hashDirectory(directory: string, root: string, hash: ReturnType<typeof createHash>): void {
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (IGNORED_DIRECTORIES.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      hashDirectory(path, root, hash);
      continue;
    }
    if (!entry.isFile() || IGNORED_FILES.has(entry.name)) continue;
    if (entry.name.endsWith(".swp") || entry.name.endsWith(".swo") || entry.name.endsWith("~")) {
      continue;
    }
    hash.update(relative(root, path));
    hash.update(readFileSync(path));
  }
}

/** Hashes the given source trees relative to `root` for the gated image revision. */
export function sourceRevision(paths: readonly string[], root: string): string {
  const hash = createHash("sha256");
  for (const path of paths) hashDirectory(path, root, hash);
  return hash.digest("hex").slice(0, 24);
}
