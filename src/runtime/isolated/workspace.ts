import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { FoundryError } from "../errors";

/**
 * Maps a host directory to its path inside the agent container.
 *
 * Both paths are resolved through `realpath` and the directory must be the
 * workspace or a descendant of it. Anything else throws
 * `FoundryError("INVALID_DESCRIPTOR")`.
 */
export function mapWorkspacePath(workspace: string, directory: string): string {
  let realWorkspace: string;
  let realDirectory: string;
  let workspaceIsDirectory: boolean;
  let directoryIsDirectory: boolean;

  try {
    realWorkspace = realpathSync(workspace);
    workspaceIsDirectory = statSync(realWorkspace).isDirectory();
  } catch (error) {
    throw new FoundryError({
      code: "INVALID_DESCRIPTOR",
      message: `Workspace is not accessible: ${workspace}`,
      cause: error,
    });
  }

  try {
    realDirectory = realpathSync(directory);
    directoryIsDirectory = statSync(realDirectory).isDirectory();
  } catch (error) {
    throw new FoundryError({
      code: "INVALID_DESCRIPTOR",
      message: `Directory is not accessible: ${directory}`,
      cause: error,
    });
  }

  if (!directoryIsDirectory) {
    throw new FoundryError({
      code: "INVALID_DESCRIPTOR",
      message: `Not a directory: ${directory}`,
    });
  }

  if (!workspaceIsDirectory) {
    throw new FoundryError({
      code: "INVALID_DESCRIPTOR",
      message: `Workspace is not a directory: ${workspace}`,
    });
  }

  const relative = path.relative(realWorkspace, realDirectory);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new FoundryError({
      code: "INVALID_DESCRIPTOR",
      message: `Directory is outside the workspace: ${directory}`,
    });
  }

  if (relative === "") return "/workspace";
  return path.posix.join("/workspace", relative.split(path.sep).join("/"));
}
