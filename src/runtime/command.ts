import { spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { Json } from "../types";
import { FoundryError } from "./errors";

/** The input to a harness-run command. */
export interface CommandInput {
  command: string;
  args?: readonly string[];
  /** The host run directory; `cwd` is resolved relative to it and confined to it. */
  directory: string;
  /** A path relative to `directory`; defaults to `"."`. An empty string is treated as `"."`. */
  cwd?: string;
  /** The command deadline; defaults to {@link DEFAULT_GATE_TIMEOUT_MS}. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** The structured result of a harness-run command. */
export interface CommandResult {
  command: string;
  args: string[];
  /** Always the relative cwd, never a host or container path. */
  cwd: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  truncated: { stdout: boolean; stderr: boolean };
  durationMs: number;
}

/** The default command deadline (5 minutes). */
export const DEFAULT_GATE_TIMEOUT_MS = 300_000;

/** The maximum command deadline (30 minutes). */
export const MAX_GATE_TIMEOUT_MS = 1_800_000;

/** The per-stream stdout/stderr capture limit (1 MiB). */
export const GATE_OUTPUT_LIMIT_BYTES = 1_048_576;

interface Capture {
  push(chunk: Buffer): void;
  text(): string;
  markTruncated(): void;
  readonly truncated: boolean;
}

function invalid(message: string, cause?: unknown): FoundryError {
  return new FoundryError({ code: "INVALID_DESCRIPTOR", message, cause });
}

function commandFailed(message: string, cause?: unknown): FoundryError {
  return new FoundryError({
    code: "COMMAND_FAILED",
    kind: "environment",
    retryable: false,
    message,
    cause,
  });
}

function abortError(): DOMException {
  return new DOMException("The command was aborted", "AbortError");
}

function createCapture(): Capture {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let truncated = false;
  return {
    push(chunk) {
      if (bytes >= GATE_OUTPUT_LIMIT_BYTES) {
        truncated = true;
        return;
      }
      const remaining = GATE_OUTPUT_LIMIT_BYTES - bytes;
      if (chunk.length <= remaining) {
        chunks.push(chunk);
        bytes += chunk.length;
        return;
      }
      chunks.push(chunk.subarray(0, remaining));
      bytes = GATE_OUTPUT_LIMIT_BYTES;
      truncated = true;
    },
    text: () => Buffer.concat(chunks).toString("utf8"),
    markTruncated() {
      truncated = true;
    },
    get truncated() {
      return truncated;
    },
  };
}

/**
 * Validates a command input.
 *
 * Throws `FoundryError("INVALID_DESCRIPTOR")` for an empty command or
 * directory, non-string arguments, an absolute or `..`-containing cwd, or a
 * timeout that is not an integer within {@link MAX_GATE_TIMEOUT_MS}. An empty
 * cwd is accepted and treated as `"."`.
 */
export function validateCommandInput(input: CommandInput): void {
  if (typeof input !== "object" || input === null) {
    throw invalid("Invalid command input");
  }
  if (typeof input.command !== "string" || input.command.length === 0) {
    throw invalid("Invalid command: expected a non-empty string");
  }
  if (typeof input.directory !== "string" || input.directory.length === 0) {
    throw invalid("Invalid command directory: expected a non-empty string");
  }
  if (input.args !== undefined) {
    if (!Array.isArray(input.args) || input.args.some((arg) => typeof arg !== "string")) {
      throw invalid("Invalid command arguments: expected an array of strings");
    }
  }
  if (input.cwd !== undefined) {
    if (typeof input.cwd !== "string") {
      throw invalid("Invalid command cwd: expected a string");
    }
    if (path.isAbsolute(input.cwd) || path.win32.isAbsolute(input.cwd)) {
      throw invalid("Invalid command cwd: expected a relative path");
    }
    if (input.cwd.split(/[\\/]/).includes("..")) {
      throw invalid("Invalid command cwd: must not contain ..");
    }
  }
  if (input.timeoutMs !== undefined) {
    if (
      !Number.isInteger(input.timeoutMs) ||
      input.timeoutMs < 1 ||
      input.timeoutMs > MAX_GATE_TIMEOUT_MS
    ) {
      throw invalid(
        `Invalid command timeout: expected an integer between 1 and ${MAX_GATE_TIMEOUT_MS}`,
      );
    }
  }
}

/**
 * Resolves and confines a command cwd to its run directory.
 *
 * Both paths are resolved through `realpath`, so a symlink escape is rejected.
 * Throws `FoundryError("INVALID_DESCRIPTOR")` when either path is inaccessible,
 * is not a directory, or the cwd escapes the directory.
 */
export function resolveCommandCwd(directory: string, cwd: string): string {
  let realDirectory: string;
  try {
    realDirectory = realpathSync(directory);
  } catch (error) {
    throw invalid(`Command directory is not accessible: ${directory}`, error);
  }
  try {
    if (!statSync(realDirectory).isDirectory()) {
      throw invalid(`Command directory is not a directory: ${directory}`);
    }
  } catch (error) {
    if (error instanceof FoundryError) throw error;
    throw invalid(`Command directory is not accessible: ${directory}`, error);
  }

  let realCwd: string;
  try {
    realCwd = realpathSync(path.resolve(realDirectory, cwd));
  } catch (error) {
    throw invalid(`Command cwd is not accessible: ${cwd}`, error);
  }
  try {
    if (!statSync(realCwd).isDirectory()) {
      throw invalid(`Command cwd is not a directory: ${cwd}`);
    }
  } catch (error) {
    if (error instanceof FoundryError) throw error;
    throw invalid(`Command cwd is not accessible: ${cwd}`, error);
  }

  if (realCwd !== realDirectory) {
    const prefix = realDirectory.endsWith(path.sep)
      ? realDirectory
      : `${realDirectory}${path.sep}`;
    if (!realCwd.startsWith(prefix)) {
      throw invalid(`Command cwd is outside the directory: ${cwd}`);
    }
  }
  return realCwd;
}

/**
 * Runs a command on the host in a detached process group.
 *
 * stdout and stderr are captured up to {@link GATE_OUTPUT_LIMIT_BYTES} each
 * and drained beyond that. A timeout kills the process group and returns a
 * `timedOut` result; an abort kills the group and rejects with an
 * `AbortError`. A failure to launch rejects with `COMMAND_FAILED`.
 */
export async function runHostCommand(input: CommandInput): Promise<CommandResult> {
  validateCommandInput(input);
  if (input.signal?.aborted) throw abortError();

  const cwd = input.cwd === undefined || input.cwd === "" ? "." : input.cwd;
  const resolvedCwd = resolveCommandCwd(input.directory, cwd);
  const timeoutMs = input.timeoutMs ?? DEFAULT_GATE_TIMEOUT_MS;
  const args = [...(input.args ?? [])];
  const startedAt = Date.now();

  return await new Promise<CommandResult>((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(input.command, args, {
        cwd: resolvedCwd,
        env: process.env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      reject(commandFailed(`Failed to run command "${input.command}"`, error));
      return;
    }

    const stdout = createCapture();
    const stderr = createCapture();
    let settled = false;
    let timedOut = false;
    let exited = false;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let openStreams = 0;
    let drainTimer: NodeJS.Timeout | undefined;

    const killGroup = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {}
      }
    };

    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      if (drainTimer !== undefined) clearTimeout(drainTimer);
      input.signal?.removeEventListener("abort", onAbort);
    };

    const result = (): CommandResult => ({
      command: input.command,
      args,
      cwd,
      exitCode: timedOut ? null : exitCode,
      signal: timedOut ? null : exitSignal,
      timedOut,
      stdout: stdout.text(),
      stderr: stderr.text(),
      truncated: { stdout: stdout.truncated, stderr: stderr.truncated },
      durationMs: Date.now() - startedAt,
    });

    const finish = (value: CommandResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const complete = () => {
      if (settled) return;
      finish(result());
    };

    const maybeComplete = () => {
      if (!exited || settled) return;
      if (openStreams === 0) {
        complete();
        return;
      }
      if (drainTimer !== undefined) return;
      drainTimer = setTimeout(() => {
        drainTimer = undefined;
        if (openStreams > 0) {
          stdout.markTruncated();
          stderr.markTruncated();
        }
        child.stdout?.destroy();
        child.stderr?.destroy();
        openStreams = 0;
        complete();
      }, 250);
    };

    const trackStream = (stream: NodeJS.ReadableStream | null) => {
      if (stream === null) return;
      openStreams += 1;
      stream.once("close", () => {
        openStreams = Math.max(0, openStreams - 1);
        maybeComplete();
      });
    };

    const onAbort = () => {
      if (exited) {
        maybeComplete();
        return;
      }
      killGroup();
      fail(abortError());
    };

    const timer = setTimeout(() => {
      if (settled) return;
      if (exited) {
        complete();
        return;
      }
      timedOut = true;
      killGroup();
      finish(result());
    }, timeoutMs);

    input.signal?.addEventListener("abort", onAbort, { once: true });

    trackStream(child.stdout);
    trackStream(child.stderr);
    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));

    child.on("error", (error) => {
      fail(commandFailed(`Failed to run command "${input.command}"`, error));
    });

    child.on("exit", (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      if (!settled && openStreams > 0) killGroup();
      maybeComplete();
    });

    child.on("close", (code, signal) => {
      if (!exited) {
        exited = true;
        exitCode = code;
        exitSignal = signal;
      }
      openStreams = 0;
      maybeComplete();
    });
  });
}

/** Converts a command result to a plain JSON value for error details and artifacts. */
export function commandResultToJson(result: CommandResult): Json {
  return {
    command: result.command,
    args: [...result.args],
    cwd: result.cwd,
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    stdout: result.stdout,
    stderr: result.stderr,
    truncated: { stdout: result.truncated.stdout, stderr: result.truncated.stderr },
    durationMs: result.durationMs,
  };
}
