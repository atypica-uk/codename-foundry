import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_GATE_TIMEOUT_MS,
  GATE_OUTPUT_LIMIT_BYTES,
  MAX_GATE_TIMEOUT_MS,
  commandResultToJson,
  runHostCommand,
  validateCommandInput,
  type CommandInput,
  type CommandResult,
} from "../../src/runtime/command";
import { createFoundry } from "../../src/runtime/foundry";
import { FoundryError } from "../../src/runtime/errors";

const directories: string[] = [];

function tempDir(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "foundry-command-"));
  directories.push(directory);
  return directory;
}

function nodeInput(
  directory: string,
  script: string,
  extra: Partial<CommandInput> = {},
): CommandInput {
  return { command: process.execPath, args: ["-e", script], directory, ...extra };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to reject");
}

function errorOf(fn: () => unknown): FoundryError {
  try {
    fn();
  } catch (error) {
    return error as FoundryError;
  }
  throw new Error("expected the call to throw");
}

interface Pids {
  self: number;
  child: number;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function groupKillScript(pidFile: string): string {
  return [
    'const { spawn } = require("node:child_process");',
    'const fs = require("node:fs");',
    'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
    `fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ self: process.pid, child: child.pid }));`,
    "setInterval(() => {}, 1000);",
  ].join("\n");
}

async function readPids(file: string): Promise<Pids> {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as Pids;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(20);
    }
  }
}

async function expectGone(pid: number): Promise<void> {
  const deadline = Date.now() + 2000;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
    if (Date.now() >= deadline) throw new Error(`process ${pid} is still alive`);
    await delay(20);
  }
}

async function expectGroupGone(pids: Pids): Promise<void> {
  try {
    await Promise.all([expectGone(pids.self), expectGone(pids.child)]);
  } catch (error) {
    try {
      process.kill(pids.self, "SIGKILL");
    } catch {}
    try {
      process.kill(pids.child, "SIGKILL");
    } catch {}
    throw error;
  }
}

const modelPolicy = {
  tiers: {
    fast: { providerID: "provider", modelID: "model" },
    balanced: { providerID: "provider", modelID: "model" },
    powerful: { providerID: "provider", modelID: "model" },
  },
  defaultTier: "fast" as const,
};

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("runHostCommand", () => {
  it("runs a command and reports a successful result", async () => {
    const directory = tempDir();
    const result = await runHostCommand(nodeInput(directory, 'process.stdout.write("hello")'));
    expect(result.command).toBe(process.execPath);
    expect(result.args).toEqual(["-e", 'process.stdout.write("hello")']);
    expect(result.cwd).toBe(".");
    expect(result.exitCode).toBe(0);
    expect(result.signal).toBeNull();
    expect(result.timedOut).toBe(false);
    expect(result.stdout).toBe("hello");
    expect(result.stderr).toBe("");
    expect(result.truncated).toEqual({ stdout: false, stderr: false });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("returns a non-zero exit result instead of throwing", async () => {
    const directory = tempDir();
    const result = await runHostCommand(
      nodeInput(directory, 'process.stderr.write("bad"); process.exit(7)'),
    );
    expect(result.exitCode).toBe(7);
    expect(result.signal).toBeNull();
    expect(result.timedOut).toBe(false);
    expect(result.stderr).toBe("bad");
  });

  it("maps a spawn failure to COMMAND_FAILED", async () => {
    const directory = tempDir();
    const error = await rejection(
      runHostCommand({
        command: `foundry-missing-binary-${process.pid}`,
        directory,
      }),
    );
    expect(error).toBeInstanceOf(FoundryError);
    const foundryError = error as FoundryError;
    expect(foundryError.code).toBe("COMMAND_FAILED");
    expect(foundryError.kind).toBe("environment");
    expect(foundryError.retryable).toBe(false);
  });

  it("kills the process group on timeout and reports timedOut", async () => {
    const directory = tempDir();
    const startedAt = Date.now();
    const result = await runHostCommand(
      nodeInput(directory, "setTimeout(() => {}, 30000)", { timeoutMs: 100 }),
    );
    expect(Date.now() - startedAt).toBeLessThan(5000);
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(result.signal).toBeNull();
  });

  it("kills the whole process group on timeout", async () => {
    const directory = tempDir();
    const pidFile = path.join(directory, "pids.json");
    const result = await runHostCommand(
      nodeInput(directory, groupKillScript(pidFile), { timeoutMs: 2_000 }),
    );
    expect(result.timedOut).toBe(true);
    const pids = await readPids(pidFile);
    expect(Number.isInteger(pids.self)).toBe(true);
    expect(Number.isInteger(pids.child)).toBe(true);
    await expectGroupGone(pids);
  });

  it("reports a signal-killed completed result", async () => {
    const directory = tempDir();
    const result = await runHostCommand(
      nodeInput(directory, 'process.kill(process.pid, "SIGTERM")'),
    );
    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBeNull();
    expect(result.signal).toBe("SIGTERM");
  });

  it("completes when a descendant keeps stdout open", async () => {
    const directory = tempDir();
    const startedAt = Date.now();
    const result = await runHostCommand({
      command: "sh",
      args: ["-c", "sleep 0.05; sleep 2 &"],
      directory,
      timeoutMs: 10_000,
    });

    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("completes when an escaped descendant keeps stdout open", async () => {
    const directory = tempDir();
    const startedAt = Date.now();
    const result = await runHostCommand(
      nodeInput(
        directory,
        `const { spawn } = require("node:child_process");
         const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 2000)"], {
           detached: true,
           stdio: ["ignore", "inherit", "inherit"],
         });
         child.unref();`,
        { timeoutMs: 10_000 },
      ),
    );

    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("caps stdout and stderr, drains the rest, and flags truncation", async () => {
    const directory = tempDir();
    const limit = GATE_OUTPUT_LIMIT_BYTES;
    const result = await runHostCommand(
      nodeInput(
        directory,
        `process.stdout.write("a".repeat(${limit + 8192})); process.stderr.write("b".repeat(${limit + 8192}));`,
        { timeoutMs: 10_000 },
      ),
    );
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.stdout).toHaveLength(limit);
    expect(result.stderr).toHaveLength(limit);
    expect(result.stdout).toBe("a".repeat(limit));
    expect(result.stderr).toBe("b".repeat(limit));
    expect(result.truncated).toEqual({ stdout: true, stderr: true });
  });

  it("runs in a relative cwd and reports the relative cwd", async () => {
    const directory = tempDir();
    const sub = path.join(directory, "sub");
    mkdirSync(sub);
    const result = await runHostCommand(
      nodeInput(directory, "process.stdout.write(process.cwd())", { cwd: "sub" }),
    );
    expect(result.cwd).toBe("sub");
    expect(result.stdout).toBe(realpathSync(sub));
  });

  it("treats an empty cwd as the run directory", async () => {
    const directory = tempDir();
    const result = await runHostCommand(
      nodeInput(directory, "process.stdout.write(process.cwd())", { cwd: "" }),
    );
    expect(result.cwd).toBe(".");
    expect(result.stdout).toBe(realpathSync(directory));
  });

  it("keeps arguments containing spaces as single arguments", async () => {
    const directory = tempDir();
    const result = await runHostCommand({
      command: process.execPath,
      args: ["-e", "process.stdout.write(process.argv.slice(1).join('|'))", "hello world", "second arg"],
      directory,
    });
    expect(result.stdout).toBe("hello world|second arg");
  });

  it("rejects an absolute cwd", async () => {
    const directory = tempDir();
    const error = await rejection(
      runHostCommand(nodeInput(directory, "", { cwd: path.join(directory, "sub") })),
    );
    expect(error).toBeInstanceOf(FoundryError);
    expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
  });

  it("rejects a cwd containing ..", async () => {
    const directory = tempDir();
    const error = await rejection(runHostCommand(nodeInput(directory, "", { cwd: ".." })));
    expect(error).toBeInstanceOf(FoundryError);
    expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");

    const nested = await rejection(
      runHostCommand(nodeInput(directory, "", { cwd: "sub/../sub" })),
    );
    expect((nested as FoundryError).code).toBe("INVALID_DESCRIPTOR");
  });

  it("rejects a symlink escaping the run directory", async () => {
    const directory = tempDir();
    const outside = tempDir();
    symlinkSync(outside, path.join(directory, "link"));
    const error = await rejection(runHostCommand(nodeInput(directory, "", { cwd: "link" })));
    expect(error).toBeInstanceOf(FoundryError);
    expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
  });

  it("rejects a cwd that is a regular file", async () => {
    const directory = tempDir();
    writeFileSync(path.join(directory, "file.txt"), "x");
    const error = await rejection(
      runHostCommand(nodeInput(directory, "", { cwd: "file.txt" })),
    );
    expect(error).toBeInstanceOf(FoundryError);
    expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
  });

  it("rejects a symlink to a sibling sharing the directory name prefix", async () => {
    const parent = tempDir();
    const directory = path.join(parent, "work");
    const sibling = path.join(parent, "workspace");
    mkdirSync(directory);
    mkdirSync(sibling);
    symlinkSync(sibling, path.join(directory, "escape"));
    const error = await rejection(
      runHostCommand(nodeInput(directory, "", { cwd: "escape" })),
    );
    expect(error).toBeInstanceOf(FoundryError);
    expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
  });

  it("rejects a nonexistent cwd or directory", async () => {
    const directory = tempDir();
    const missingCwd = await rejection(
      runHostCommand(nodeInput(directory, "", { cwd: "missing" })),
    );
    expect((missingCwd as FoundryError).code).toBe("INVALID_DESCRIPTOR");

    const missingDirectory = await rejection(
      runHostCommand(nodeInput(path.join(directory, "missing"), "")),
    );
    expect((missingDirectory as FoundryError).code).toBe("INVALID_DESCRIPTOR");
  });

  it("rejects with AbortError and kills the process group when aborted", async () => {
    const directory = tempDir();
    const controller = new AbortController();
    const startedAt = Date.now();
    const pending = runHostCommand(
      nodeInput(directory, "setTimeout(() => {}, 30000)", {
        timeoutMs: 20_000,
        signal: controller.signal,
      }),
    );
    setTimeout(() => controller.abort(), 50);
    const error = await rejection(pending);
    expect(Date.now() - startedAt).toBeLessThan(5000);
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
  });

  it("kills the whole process group on abort", async () => {
    const directory = tempDir();
    const pidFile = path.join(directory, "pids.json");
    const controller = new AbortController();
    const pending = runHostCommand(
      nodeInput(directory, groupKillScript(pidFile), {
        timeoutMs: 20_000,
        signal: controller.signal,
      }),
    );
    const pids = await readPids(pidFile);
    expect(Number.isInteger(pids.self)).toBe(true);
    expect(Number.isInteger(pids.child)).toBe(true);
    controller.abort();
    const error = await rejection(pending);
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
    await expectGroupGone(pids);
  });

  it("rejects with AbortError when the signal is already aborted", async () => {
    const directory = tempDir();
    const controller = new AbortController();
    controller.abort();
    const error = await rejection(
      runHostCommand(nodeInput(directory, "", { signal: controller.signal })),
    );
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
  });
});

describe("commandResultToJson", () => {
  it("returns a plain field-for-field copy with a copied args array", () => {
    const result: CommandResult = {
      command: "node",
      args: ["-e", "x"],
      cwd: "sub",
      exitCode: null,
      signal: "SIGTERM",
      timedOut: false,
      stdout: "out",
      stderr: "err",
      truncated: { stdout: true, stderr: false },
      durationMs: 12,
    };
    const json = commandResultToJson(result);
    expect(json).toEqual({
      command: "node",
      args: ["-e", "x"],
      cwd: "sub",
      exitCode: null,
      signal: "SIGTERM",
      timedOut: false,
      stdout: "out",
      stderr: "err",
      truncated: { stdout: true, stderr: false },
      durationMs: 12,
    });
    expect(json).not.toBe(result);
    (json as { args: string[] }).args.push("added");
    expect(result.args).toEqual(["-e", "x"]);
  });
});

describe("validateCommandInput", () => {
  let directory = "";

  beforeAll(() => {
    directory = mkdtempSync(path.join(tmpdir(), "foundry-command-validation-"));
  });

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("accepts a minimal input and explicit bounds", () => {
    expect(() => validateCommandInput({ command: "node", directory })).not.toThrow();
    expect(() =>
      validateCommandInput({ command: "node", directory, cwd: "sub" }),
    ).not.toThrow();
    expect(() =>
      validateCommandInput({ command: "node", directory, cwd: "" }),
    ).not.toThrow();
    expect(() =>
      validateCommandInput({ command: "node", directory, timeoutMs: 1 }),
    ).not.toThrow();
    expect(() =>
      validateCommandInput({ command: "node", directory, timeoutMs: MAX_GATE_TIMEOUT_MS }),
    ).not.toThrow();
    expect(() =>
      validateCommandInput({ command: "node", directory, args: ["a", "b"] }),
    ).not.toThrow();
  });

  it("rejects an empty or missing command", () => {
    for (const command of ["", undefined, null, 42]) {
      const error = errorOf(() =>
        validateCommandInput({ command, directory } as unknown as CommandInput),
      );
      expect(error).toBeInstanceOf(FoundryError);
      expect(error.code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("rejects a missing or empty directory", () => {
    for (const value of ["", undefined, null, 42]) {
      const error = errorOf(() =>
        validateCommandInput({ command: "node", directory: value } as unknown as CommandInput),
      );
      expect(error.code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("rejects non-string arguments", () => {
    for (const args of [[1], [null], ["ok", {}], "string"]) {
      const error = errorOf(() =>
        validateCommandInput({ command: "node", directory, args } as unknown as CommandInput),
      );
      expect(error.code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("rejects out-of-range, non-integer and non-finite timeouts", () => {
    for (const timeoutMs of [0, -1, 1.5, MAX_GATE_TIMEOUT_MS + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const error = errorOf(() =>
        validateCommandInput({ command: "node", directory, timeoutMs }),
      );
      expect(error.code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("rejects absolute cwd values and .. segments", () => {
    for (const cwd of ["/tmp", path.join(directory, "sub"), "..", "a/../b", "../a"]) {
      const error = errorOf(() =>
        validateCommandInput({ command: "node", directory, cwd }),
      );
      expect(error.code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("uses the default timeout", () => {
    expect(DEFAULT_GATE_TIMEOUT_MS).toBe(300_000);
  });
});

describe("Foundry.runCommand", () => {
  it("runs on the host in embedded mode", async () => {
    const directory = tempDir();
    const foundry = await createFoundry({ modelPolicy, agents: [] });
    try {
      const result = await foundry.runCommand(
        nodeInput(directory, 'process.stdout.write("embedded")'),
      );
      expect(result.stdout).toBe("embedded");
      expect(result.exitCode).toBe(0);
    } finally {
      await foundry.close();
    }
  });

  it("rejects after close with RUNTIME_BOOT_FAILED", async () => {
    const directory = tempDir();
    const foundry = await createFoundry({ modelPolicy, agents: [] });
    await foundry.close();
    const error = await rejection(
      foundry.runCommand(nodeInput(directory, 'process.stdout.write("no")')),
    );
    expect(error).toBeInstanceOf(FoundryError);
    expect((error as FoundryError).code).toBe("RUNTIME_BOOT_FAILED");
  });

  it("rejects command execution in client mode with INVALID_DESCRIPTOR", async () => {
    const directory = tempDir();
    const foundry = await createFoundry({
      modelPolicy,
      agents: [],
      runtime: { mode: "client", baseURL: "http://127.0.0.1:1" },
    });
    try {
      const error = await rejection(foundry.runCommand(nodeInput(directory, "")));
      expect(error).toBeInstanceOf(FoundryError);
      expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    } finally {
      await foundry.close();
    }
  });
});
