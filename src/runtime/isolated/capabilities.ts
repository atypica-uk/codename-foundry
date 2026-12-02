import { lstatSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { CapabilitySet } from "../capabilities";
import { FoundryError } from "../errors";

function invalid(message: string, cause?: unknown): FoundryError {
  return new FoundryError({
    code: "INVALID_DESCRIPTOR",
    message,
    ...(cause === undefined ? {} : { cause }),
  });
}

function contains(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

function realDirectory(label: string, directory: string): string {
  try {
    const real = realpathSync(directory);
    if (!statSync(real).isDirectory()) {
      throw invalid(`${label} is not a directory: ${directory}`);
    }
    return real;
  } catch (error) {
    if (error instanceof FoundryError) throw error;
    throw invalid(`${label} is not accessible: ${directory}`, error);
  }
}

function nearestExistingReal(root: string): string {
  let current = root;
  const suffix: string[] = [];

  for (;;) {
    let exists = false;
    try {
      lstatSync(current);
      exists = true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw invalid(`Capability path is not accessible: ${root}`, error);
      }
    }

    if (exists) {
      let real: string;
      try {
        real = realpathSync(current);
      } catch (error) {
        throw invalid(`Capability path is not accessible: ${root}`, error);
      }
      if (suffix.length > 0) {
        let isDirectory: boolean;
        try {
          isDirectory = statSync(real).isDirectory();
        } catch (error) {
          throw invalid(`Capability path is not accessible: ${root}`, error);
        }
        if (!isDirectory) {
          throw invalid(`Capability path is not accessible: ${root}`);
        }
      }
      return suffix.length === 0 ? real : path.join(real, ...suffix);
    }

    const parent = path.dirname(current);
    if (parent === current) {
      throw invalid(`Capability path is not accessible: ${root}`);
    }
    suffix.unshift(path.basename(current));
    current = parent;
  }
}

/**
 * Maps an absolute host capability root to its path inside the agent container.
 *
 * The root must resolve inside `runDirectory`, which must be inside
 * `workspace`. The nearest existing ancestor is resolved through `realpath`
 * so a missing leaf can still be a create target while symlinks cannot escape
 * the run directory. Roots outside the run directory, relative roots and
 * broken symlinks throw `FoundryError("INVALID_DESCRIPTOR")`.
 */
export function mapCapabilityRoot(
  workspace: string,
  runDirectory: string,
  root: string,
): string {
  if (!path.isAbsolute(root)) {
    throw invalid(`Capability path must be absolute: ${root}`);
  }

  const realWorkspace = realDirectory("Workspace", workspace);
  const realRunDirectory = realDirectory("Run directory", runDirectory);
  if (!contains(realWorkspace, realRunDirectory)) {
    throw invalid(`Run directory is outside the workspace: ${runDirectory}`);
  }

  const realRoot = nearestExistingReal(path.resolve(root));
  if (!contains(realRunDirectory, realRoot)) {
    throw invalid(`Capability path is outside the run directory: ${root}`);
  }

  const relative = path.relative(realWorkspace, realRoot);
  if (relative === "") return "/workspace";
  return path.posix.join("/workspace", relative.split(path.sep).join("/"));
}

/**
 * Maps every capability path root to its container path.
 *
 * Returns `undefined` for an omitted capability set, preserves an empty path
 * list, and copies every other field unchanged.
 */
export function mapCapabilitySet(
  workspace: string,
  runDirectory: string,
  capabilities: CapabilitySet | undefined,
): CapabilitySet | undefined {
  if (capabilities === undefined) return undefined;

  const result: CapabilitySet = {};
  if (capabilities.tools !== undefined) result.tools = [...capabilities.tools];
  if (capabilities.paths !== undefined) {
    result.paths = capabilities.paths.map((root) =>
      mapCapabilityRoot(workspace, runDirectory, root),
    );
  }
  if (capabilities.allowShell !== undefined) result.allowShell = capabilities.allowShell;
  return result;
}
