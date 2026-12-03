import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";

/**
 * A repository state field a step may capture.
 *
 * Structurally compatible with the host's `RepoCapture`; this module is copied
 * into the image and must not import from the host package.
 */
export type RepoCapture = "head" | "tree" | "status" | "diff";

/**
 * The repository state captured inside the agent container.
 *
 * Structurally compatible with the host's `RepoState`; the host validates this
 * shape as untrusted input after receiving it over the control channel.
 */
export interface RepoState {
  /** The commit ID of HEAD; omitted in an unborn repository. */
  head?: string;
  /** The tree ID of HEAD; omitted in an unborn repository. */
  tree?: string;
  /** Whether status entries or non-ignored untracked files exist. */
  dirty: boolean;
  /** Rendered porcelain v1 status lines, empty when clean. */
  status: string;
  /** Status paths plus non-ignored untracked files, relative to the run directory. */
  changedFiles: string[];
  /** Changes versus HEAD (or the empty tree when unborn), possibly truncated. */
  diff?: string;
  /** Whether the diff exceeded the capture cap. */
  truncated?: boolean;
}

/** Timing and size bounds for one repository state capture. */
export interface RepoCaptureOptions {
  /** The run signal; aborting rejects with an `AbortError`. */
  signal?: AbortSignal;
  /** The total budget for every git command; defaults to 15 seconds. */
  timeoutMs?: number;
  /** The diff stdout cap; defaults to 1 MiB. */
  diffLimitBytes?: number;
  /** The status and untracked-list stdout cap; defaults to 4 MiB. */
  statusLimitBytes?: number;
}

/** The failure thrown when a repository state cannot be captured completely. */
export class RepoCaptureError extends Error {
  readonly code = "REPO_STATE_FAILED" as const;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "RepoCaptureError";
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_COMMAND_TIMEOUT_MS = 5_000;
const DEFAULT_DIFF_LIMIT_BYTES = 1024 * 1024;
const DEFAULT_STATUS_LIMIT_BYTES = 4 * 1024 * 1024;
const SMALL_OUTPUT_LIMIT_BYTES = 64 * 1024;
const STDERR_LIMIT_BYTES = 64 * 1024;
const CAPTURES: readonly RepoCapture[] = Object.freeze(["head", "tree", "status", "diff"]);

interface GitContext {
  directory: string;
  env: NodeJS.ProcessEnv;
  config: string[];
  signal?: AbortSignal;
  deadline: number;
}

interface GitRun {
  stdout: Buffer;
  stderr: Buffer;
  code: number | null;
  capExceeded: boolean;
  timedOut: boolean;
  aborted: boolean;
  spawnError?: unknown;
}

function captureEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of Object.keys(process.env)) {
    if (key === "PATH" || key === "TMPDIR" || key === "LANG" || key.startsWith("LC_")) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
  }
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_SYSTEM = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_PAGER = "cat";
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

function configArgs(directory: string): string[] {
  return [
    "-c",
    `safe.directory=${directory}`,
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "credential.helper=",
    "-c",
    "core.fileMode=true",
    "-c",
    "status.showUntrackedFiles=normal",
    "-c",
    "diff.ignoreSubmodules=none",
    "-c",
    "core.attributesFile=/dev/null",
  ];
}

function abortError(): Error {
  return new DOMException("Repository state capture was aborted", "AbortError");
}

function failure(message: string, cause?: unknown): RepoCaptureError {
  return new RepoCaptureError(message, cause === undefined ? undefined : { cause });
}

function decode(buffer: Buffer): string {
  return buffer.toString("utf8");
}

function stderrDetail(result: GitRun): string {
  const text = decode(result.stderr).trim();
  if (text === "") return "";
  const clipped = text.length > 1_000 ? `${text.slice(0, 1_000)}…` : text;
  return `: ${clipped}`;
}

function runGit(args: string[], context: GitContext, stdoutLimit: number): Promise<GitRun> {
  return new Promise<GitRun>((resolve) => {
    const signal = context.signal;
    if (signal?.aborted) {
      resolve(emptyRun({ aborted: true }));
      return;
    }
    const remaining = context.deadline - Date.now();
    if (remaining <= 0) {
      resolve(emptyRun({ timedOut: true }));
      return;
    }

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("git", [...context.config, ...args], {
        cwd: context.directory,
        env: context.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve(emptyRun({ spawnError: error }));
      return;
    }

    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let capExceeded = false;
    const stderr: Buffer[] = [];
    let stderrBytes = 0;
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let spawnError: unknown;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, Math.min(MAX_COMMAND_TIMEOUT_MS, remaining));

    const onAbort = () => {
      aborted = true;
      child.kill("SIGKILL");
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        code: child.exitCode,
        capExceeded,
        timedOut,
        aborted,
        spawnError,
      });
    };

    child.once("exit", () => clearTimeout(timer));
    child.stdout?.on("data", (chunk: Buffer) => {
      if (capExceeded) return;
      stdout.push(chunk);
      stdoutBytes += chunk.length;
      if (stdoutBytes > stdoutLimit) {
        capExceeded = true;
        const overflow = stdoutBytes - stdoutLimit;
        const last = stdout[stdout.length - 1]!;
        if (overflow >= last.length) {
          stdout.pop();
        } else {
          stdout[stdout.length - 1] = last.subarray(0, last.length - overflow);
        }
        stdoutBytes = stdoutLimit;
        child.kill("SIGKILL");
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes >= STDERR_LIMIT_BYTES) return;
      const room = STDERR_LIMIT_BYTES - stderrBytes;
      const slice = chunk.length <= room ? chunk : chunk.subarray(0, room);
      stderr.push(slice);
      stderrBytes += slice.length;
    });
    child.once("error", (error) => {
      spawnError = error;
    });
    child.once("close", finish);
  });
}

function emptyRun(overrides: Partial<GitRun>): GitRun {
  return {
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    code: null,
    capExceeded: false,
    timedOut: false,
    aborted: false,
    ...overrides,
  };
}

function throwIfInterrupted(result: GitRun, what: string): void {
  if (result.aborted) throw abortError();
  if (result.spawnError !== undefined) {
    throw failure(`${what} failed: git could not be started`, result.spawnError);
  }
  if (result.timedOut) throw failure(`${what} timed out`);
}

function succeed(result: GitRun, what: string, limit: number): Buffer {
  throwIfInterrupted(result, what);
  if (result.capExceeded) throw failure(`${what} exceeded the ${limit}-byte cap`);
  if (result.code !== 0) {
    throw failure(`${what} failed with exit code ${result.code ?? "unknown"}${stderrDetail(result)}`);
  }
  return result.stdout;
}

/**
 * Validates a capture selection and returns the normalized selection.
 *
 * Accepts `"all"` or a non-empty array of known capture names without
 * duplicates. Anything else throws a {@link RepoCaptureError}; the control
 * server uses this to reject a bad request before running Git.
 */
export function validateRepoCapture(value: unknown): RepoCapture[] | "all" {
  if (value === "all") return "all";
  if (!Array.isArray(value) || value.length === 0) {
    throw failure('Invalid repository capture: expected "all" or a non-empty array');
  }
  const selected: RepoCapture[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !CAPTURES.includes(entry as RepoCapture)) {
      throw failure(`Unknown repository capture "${String(entry)}"`);
    }
    if (selected.includes(entry as RepoCapture)) {
      throw failure(`Duplicate repository capture "${entry}"`);
    }
    selected.push(entry as RepoCapture);
  }
  return selected;
}

function normalizeCapture(value: RepoCapture[] | "all"): Set<RepoCapture> {
  const validated = validateRepoCapture(value);
  return new Set(validated === "all" ? CAPTURES : validated);
}

interface StatusEntry {
  code: string;
  path: string;
  originalPath?: string;
}

interface ParsedStatus {
  entries: StatusEntry[];
  paths: string[];
  rendered: string;
}

function parseStatus(raw: Buffer): ParsedStatus {
  const parts = decode(raw).split("\0");
  const entries: StatusEntry[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const record = parts[index]!;
    if (record === "") continue;
    const code = record.slice(0, 2);
    const path = record.slice(3);
    if (code.includes("R") || code.includes("C")) {
      const originalPath = parts[index + 1] ?? "";
      index += 1;
      entries.push({ code, path, originalPath });
    } else {
      entries.push({ code, path });
    }
  }
  const rendered = entries
    .map((entry) =>
      entry.originalPath === undefined
        ? `${entry.code} ${entry.path}`
        : `${entry.code} ${entry.originalPath} -> ${entry.path}`,
    )
    .join("\n");
  return {
    entries,
    paths: entries.flatMap((entry) =>
      entry.originalPath === undefined ? [entry.path] : [entry.originalPath, entry.path],
    ),
    rendered: rendered === "" ? "" : `${rendered}\n`,
  };
}

function parseNulPaths(raw: Buffer): string[] {
  return decode(raw)
    .split("\0")
    .filter((value) => value !== "");
}

function stripIncompleteUtf8(bytes: Buffer): Buffer {
  if (bytes.length === 0) return bytes;
  let index = bytes.length - 1;
  let continuations = 0;
  while (index >= 0 && continuations < 3 && (bytes[index]! & 0xc0) === 0x80) {
    index -= 1;
    continuations += 1;
  }
  if (index < 0) return bytes;
  const lead = bytes[index]!;
  let expected: number;
  if ((lead & 0x80) === 0) expected = 1;
  else if ((lead & 0xe0) === 0xc0) expected = 2;
  else if ((lead & 0xf0) === 0xe0) expected = 3;
  else if ((lead & 0xf8) === 0xf0) expected = 4;
  else return bytes;
  if (bytes.length - index < expected) return bytes.subarray(0, index);
  return bytes;
}

async function emptyTreeId(context: GitContext): Promise<string> {
  const result = await runGit(
    ["hash-object", "-t", "tree", "--stdin"],
    context,
    SMALL_OUTPUT_LIMIT_BYTES,
  );
  const value = decode(succeed(result, "Empty tree hash", SMALL_OUTPUT_LIMIT_BYTES)).trim();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)) {
    throw failure("Empty tree hash was not a valid object ID");
  }
  return value;
}

async function captureDiff(
  context: GitContext,
  born: boolean,
  diffLimitBytes: number,
): Promise<{ diff: string; truncated: boolean }> {
  const base = born ? "HEAD" : await emptyTreeId(context);
  const result = await runGit(
    ["diff", "--no-color", "--no-ext-diff", "--no-textconv", base],
    context,
    diffLimitBytes,
  );
  throwIfInterrupted(result, "Repository diff");
  if (!result.capExceeded && result.code !== 0) {
    throw failure(
      `Repository diff failed with exit code ${result.code ?? "unknown"}${stderrDetail(result)}`,
    );
  }
  if (result.capExceeded) {
    return { diff: decode(stripIncompleteUtf8(result.stdout)), truncated: true };
  }
  return { diff: decode(result.stdout), truncated: false };
}

/**
 * Captures the repository state of `directory` with fixed, read-only git
 * commands.
 *
 * The repository root must equal `directory`'s realpath. Status and non-ignored
 * untracked files are always captured; `head`, `tree` and `diff` are captured
 * only when selected. Diffs are killed at `diffLimitBytes` and reported with
 * `truncated: true`; status and untracked output exceeding their cap, a
 * non-zero git exit other than an unborn HEAD, a missing git, or the total
 * timeout reject with a {@link RepoCaptureError} (`code: "REPO_STATE_FAILED"`).
 * Aborting `signal` rejects with an `AbortError` instead.
 */
export async function captureRepoState(
  directory: string,
  capture: RepoCapture[] | "all",
  options: RepoCaptureOptions = {},
): Promise<RepoState> {
  const selected = normalizeCapture(capture);
  const signal = options.signal;
  if (signal?.aborted) throw abortError();

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const diffLimitBytes = options.diffLimitBytes ?? DEFAULT_DIFF_LIMIT_BYTES;
  const statusLimitBytes = options.statusLimitBytes ?? DEFAULT_STATUS_LIMIT_BYTES;
  const deadline = Date.now() + timeoutMs;

  let root: string;
  try {
    root = realpathSync(directory);
  } catch (error) {
    throw failure(`Repository directory is not accessible: ${directory}`, error);
  }

  const context: GitContext = {
    directory: root,
    env: captureEnvironment(),
    config: configArgs(root),
    signal,
    deadline,
  };

  const top = decode(
    succeed(
      await runGit(["rev-parse", "--show-toplevel"], context, SMALL_OUTPUT_LIMIT_BYTES),
      "Repository root check",
      SMALL_OUTPUT_LIMIT_BYTES,
    ),
  ).replace(/\r?\n$/, "");
  let topReal: string;
  try {
    topReal = realpathSync(top);
  } catch (error) {
    throw failure("Repository root does not match the run directory", error);
  }
  if (topReal !== root) {
    throw failure("Repository root does not match the run directory");
  }

  const status = parseStatus(
    succeed(
      await runGit(
        [
          "status",
          "--porcelain=v1",
          "-z",
          "--untracked-files=normal",
          "--ignore-submodules=none",
        ],
        context,
        statusLimitBytes,
      ),
      "Repository status",
      statusLimitBytes,
    ),
  );
  const untracked = parseNulPaths(
    succeed(
      await runGit(
        ["ls-files", "--others", "--exclude-standard", "-z"],
        context,
        statusLimitBytes,
      ),
      "Untracked file list",
      statusLimitBytes,
    ),
  );
  const changedFiles = [...new Set([...status.paths, ...untracked])];

  const headResult = await runGit(
    ["rev-parse", "--verify", "--quiet", "HEAD"],
    context,
    SMALL_OUTPUT_LIMIT_BYTES,
  );
  throwIfInterrupted(headResult, "HEAD check");
  if (headResult.capExceeded) throw failure("HEAD check exceeded its output cap");
  if (headResult.code !== 0 && headResult.code !== 1) {
    throw failure(
      `HEAD check failed with exit code ${headResult.code ?? "unknown"}${stderrDetail(headResult)}`,
    );
  }
  const born = headResult.code === 0;

  const state: RepoState = {
    dirty: changedFiles.length > 0,
    status: status.rendered,
    changedFiles,
  };

  if (born && selected.has("head")) {
    state.head = decode(
      succeed(
        await runGit(["rev-parse", "HEAD"], context, SMALL_OUTPUT_LIMIT_BYTES),
        "HEAD",
        SMALL_OUTPUT_LIMIT_BYTES,
      ),
    ).trim();
  }
  if (born && selected.has("tree")) {
    state.tree = decode(
      succeed(
        await runGit(["rev-parse", "HEAD^{tree}"], context, SMALL_OUTPUT_LIMIT_BYTES),
        "HEAD tree",
        SMALL_OUTPUT_LIMIT_BYTES,
      ),
    ).trim();
  }
  if (selected.has("diff")) {
    const diff = await captureDiff(context, born, diffLimitBytes);
    state.diff = diff.diff;
    if (diff.truncated) state.truncated = true;
  }
  return state;
}
