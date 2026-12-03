import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureRepoState, RepoCaptureError } from "../../isolated/src/repoCapture";

const tempDirs: string[] = [];

function makeTempDir(prefix = "foundry-repo-capture-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const FIXTURE_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, env: FIXTURE_ENV, encoding: "utf8" });
}

function initRepo(objectFormat: "sha1" | "sha256" = "sha1"): string {
  const dir = makeTempDir("foundry-repo-fixture-");
  const formatArgs = objectFormat === "sha256" ? ["--object-format=sha256"] : [];
  git(dir, ["init", "-q", "-b", "main", ...formatArgs]);
  return dir;
}

function write(dir: string, name: string, content: string | Buffer): void {
  const target = path.join(dir, name);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function commitAll(dir: string, message = "commit"): void {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message]);
}

async function failureOf(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new Error("expected capture to fail");
}

describe("captureRepoState preconditions", () => {
  it("fails outside a repository", async () => {
    const dir = makeTempDir();
    const error = await failureOf(captureRepoState(dir, "all"));
    expect(error).toBeInstanceOf(RepoCaptureError);
    expect(error.code).toBe("REPO_STATE_FAILED");
  });

  it("fails when the repository root is not the run directory", async () => {
    const root = initRepo();
    write(root, "a.txt", "a\n");
    commitAll(root);
    mkdirSync(path.join(root, "sub"));
    const error = await failureOf(captureRepoState(path.join(root, "sub"), "all"));
    expect(error.code).toBe("REPO_STATE_FAILED");
  });

  it("fails when the directory does not exist", async () => {
    const dir = path.join(makeTempDir(), "missing");
    const error = await failureOf(captureRepoState(dir, "all"));
    expect(error.code).toBe("REPO_STATE_FAILED");
  });
});

describe("captureRepoState state", () => {
  it("captures a clean committed repository", async () => {
    const dir = initRepo();
    write(dir, "a.txt", "a\n");
    commitAll(dir);
    const state = await captureRepoState(dir, "all");
    expect(state.head).toBe(git(dir, ["rev-parse", "HEAD"]).trim());
    expect(state.tree).toBe(git(dir, ["rev-parse", "HEAD^{tree}"]).trim());
    expect(state.dirty).toBe(false);
    expect(state.status).toBe("");
    expect(state.changedFiles).toEqual([]);
    expect(state.diff).toBe("");
    expect(state.truncated).toBeUndefined();
  });

  it("omits head, tree and diff when they are not requested", async () => {
    const dir = initRepo();
    write(dir, "a.txt", "a\n");
    commitAll(dir);
    write(dir, "a.txt", "b\n");
    const state = await captureRepoState(dir, ["status"]);
    expect(state).not.toHaveProperty("head");
    expect(state).not.toHaveProperty("tree");
    expect(state).not.toHaveProperty("diff");
    expect(state.dirty).toBe(true);
    expect(state.status).toContain(" M a.txt");
    expect(state.changedFiles).toEqual(["a.txt"]);
  });

  it("reports a modified tracked file and its diff", async () => {
    const dir = initRepo();
    write(dir, "a.txt", "one\n");
    commitAll(dir);
    write(dir, "a.txt", "two\n");
    const state = await captureRepoState(dir, ["head", "diff"]);
    expect(state.dirty).toBe(true);
    expect(state.status).toBe(" M a.txt\n");
    expect(state.changedFiles).toEqual(["a.txt"]);
    expect(state.diff).toContain("-one");
    expect(state.diff).toContain("+two");
    expect(state.truncated).toBeUndefined();
  });

  it("reports staged changes in status and diff", async () => {
    const dir = initRepo();
    write(dir, "a.txt", "one\n");
    commitAll(dir);
    write(dir, "a.txt", "two\n");
    git(dir, ["add", "a.txt"]);
    const state = await captureRepoState(dir, "all");
    expect(state.status).toBe("M  a.txt\n");
    expect(state.changedFiles).toEqual(["a.txt"]);
    expect(state.diff).toContain("+two");
  });

  it("lists untracked files without putting them in the diff", async () => {
    const dir = initRepo();
    write(dir, "a.txt", "a\n");
    commitAll(dir);
    write(dir, "untracked.txt", "secret untracked content\n");
    const state = await captureRepoState(dir, "all");
    expect(state.dirty).toBe(true);
    expect(state.status).toContain("?? untracked.txt");
    expect(state.changedFiles).toEqual(["untracked.txt"]);
    expect(state.diff).toBe("");
    expect(state.diff).not.toContain("secret untracked content");
  });

  it("renders a rename and includes both paths", async () => {
    const dir = initRepo();
    write(dir, "old.txt", "content\n");
    commitAll(dir);
    git(dir, ["mv", "old.txt", "new.txt"]);
    const state = await captureRepoState(dir, "all");
    expect(state.status).toBe("R  old.txt -> new.txt\n");
    expect([...state.changedFiles].sort()).toEqual(["new.txt", "old.txt"]);
    expect(state.diff).toContain("rename from old.txt");
    expect(state.diff).toContain("rename to new.txt");
  });

  it("handles a filename containing a newline", async () => {
    const dir = initRepo();
    write(dir, "a.txt", "a\n");
    commitAll(dir);
    write(dir, "new\nline.txt", "x\n");
    const state = await captureRepoState(dir, "all");
    expect(state.changedFiles).toEqual(["new\nline.txt"]);
    expect(state.status).toBe("?? new\nline.txt\n");
    expect(state.dirty).toBe(true);
  });

  it("reports a binary change as diff text", async () => {
    const dir = initRepo();
    write(dir, "bin.dat", Buffer.from([0, 1, 2, 3, 0, 255]));
    commitAll(dir);
    write(dir, "bin.dat", Buffer.from([0, 1, 2, 9, 0, 255, 7]));
    const state = await captureRepoState(dir, ["diff"]);
    expect(state.dirty).toBe(true);
    expect(state.diff).toContain("Binary files");
    expect(state.truncated).toBeUndefined();
  });
});

describe("captureRepoState unborn repositories", () => {
  it.each(["sha1", "sha256"] as const)(
    "captures all fields against the empty tree in an unborn %s repository",
    async (format) => {
      const dir = initRepo(format);
      write(dir, "added.txt", "hello\n");
      git(dir, ["add", "added.txt"]);
      const state = await captureRepoState(dir, "all");
      expect(state).not.toHaveProperty("head");
      expect(state).not.toHaveProperty("tree");
      expect(state.dirty).toBe(true);
      expect(state.status).toBe("A  added.txt\n");
      expect(state.changedFiles).toEqual(["added.txt"]);
      expect(state.diff).toContain("new file mode");
      expect(state.diff).toContain("+hello");
      expect(state.truncated).toBeUndefined();
    },
  );

  it("captures diff only for an unborn repository", async () => {
    const dir = initRepo();
    write(dir, "added.txt", "hello\n");
    git(dir, ["add", "added.txt"]);
    const state = await captureRepoState(dir, ["diff"]);
    expect(state).not.toHaveProperty("head");
    expect(state).not.toHaveProperty("tree");
    expect(state.status).toBe("A  added.txt\n");
    expect(state.changedFiles).toEqual(["added.txt"]);
    expect(state.diff).toContain("+hello");
  });
});

describe("captureRepoState diff truncation", () => {
  it("resolves truncated at the diff cap", async () => {
    const dir = initRepo();
    write(dir, "big.txt", "start\n");
    commitAll(dir);
    const lines = Array.from({ length: 500 }, (_, index) => `line-${index}`).join("\n");
    write(dir, "big.txt", `${lines}\n`);
    const state = await captureRepoState(dir, ["diff"], { diffLimitBytes: 64 });
    expect(state.truncated).toBe(true);
    expect(state.diff).toBeTypeOf("string");
    expect(Buffer.byteLength(state.diff!, "utf8")).toBeLessThanOrEqual(64);
  });

  it("does not split a UTF-8 code point at the cap", async () => {
    const dir = initRepo();
    write(dir, "big.txt", "start\n");
    commitAll(dir);
    write(dir, "big.txt", `start\n${"🙂".repeat(2_000)}\n`);

    const full = await captureRepoState(dir, ["diff"]);
    const fullDiff = full.diff ?? "";
    const emoji = "🙂";
    const prefix = fullDiff.slice(0, fullDiff.indexOf(emoji));
    expect(fullDiff).toContain(emoji);
    const emojiOffset = Buffer.byteLength(prefix, "utf8");
    const limit = emojiOffset + 2;

    const cut = await captureRepoState(dir, ["diff"], { diffLimitBytes: limit });
    expect(cut.truncated).toBe(true);
    expect(cut.diff).not.toContain("\uFFFD");
    expect(Buffer.byteLength(cut.diff!, "utf8")).toBeLessThanOrEqual(limit);
    expect(cut.diff).toBe(prefix);
    expect(fullDiff.startsWith(cut.diff!)).toBe(true);
  });
});

describe("captureRepoState caps and failures", () => {
  it("fails when the status output exceeds its cap", async () => {
    const dir = initRepo();
    for (let index = 0; index < 20; index += 1) {
      write(dir, `untracked-file-with-a-name-${index}.txt`, "x\n");
    }
    const error = await failureOf(captureRepoState(dir, "all", { statusLimitBytes: 32 }));
    expect(error.code).toBe("REPO_STATE_FAILED");
    expect(error.message).toMatch(/status/i);
  });

  it("fails when the untracked list exceeds its cap", async () => {
    const dir = initRepo();
    for (let index = 0; index < 20; index += 1) {
      write(dir, `d/untracked-${index}.txt`, "x\n");
    }
    const error = await failureOf(captureRepoState(dir, "all", { statusLimitBytes: 32 }));
    expect(error.code).toBe("REPO_STATE_FAILED");
    expect(error.message).toMatch(/untracked/i);
  });

  it("fails when the total timeout expires", async () => {
    const dir = initRepo();
    const shimDir = makeTempDir("foundry-git-shim-");
    const shim = path.join(shimDir, "git");
    writeFileSync(shim, "#!/bin/sh\nexec sleep 5\n");
    chmodSync(shim, 0o755);
    vi.stubEnv("PATH", `${shimDir}${path.delimiter}${process.env.PATH ?? ""}`);

    const error = await failureOf(captureRepoState(dir, "all", { timeoutMs: 100 }));
    expect(error).toBeInstanceOf(RepoCaptureError);
    expect(error.code).toBe("REPO_STATE_FAILED");
    expect(error.message).toMatch(/timed out/i);
  });

  it("fails on a non-zero git exit", async () => {
    const dir = initRepo();
    writeFileSync(path.join(dir, ".git", "index"), "not an index\n");
    const error = await failureOf(captureRepoState(dir, "all"));
    expect(error).toBeInstanceOf(RepoCaptureError);
    expect(error.code).toBe("REPO_STATE_FAILED");
  });
});

describe("captureRepoState environment and config", () => {
  it("ignores inherited GIT_DIR and GIT_WORK_TREE", async () => {
    const first = initRepo();
    write(first, "a.txt", "a\n");
    commitAll(first);
    const expectedHead = git(first, ["rev-parse", "HEAD"]).trim();

    const second = initRepo();
    write(second, "b.txt", "b\n");
    commitAll(second);

    vi.stubEnv("GIT_DIR", path.join(second, ".git"));
    vi.stubEnv("GIT_WORK_TREE", second);

    const state = await captureRepoState(first, "all");
    expect(state.head).toBe(expectedHead);
    expect(state.changedFiles).toEqual([]);
    expect(state.diff).toBe("");
  });

  it("enables core.fileMode so a mode change is visible", async () => {
    const dir = initRepo();
    write(dir, "mode.txt", "f\n");
    commitAll(dir);
    git(dir, ["config", "core.fileMode", "false"]);
    chmodSync(path.join(dir, "mode.txt"), 0o755);

    const state = await captureRepoState(dir, ["status", "diff"]);
    expect(state.dirty).toBe(true);
    expect(state.status).toContain(" M mode.txt");
    expect(state.changedFiles).toEqual(["mode.txt"]);
    expect(state.diff).toContain("mode 100755");
  });

  it("disables external diff drivers", async () => {
    const dir = initRepo();
    write(dir, "a.txt", "one\n");
    commitAll(dir);
    const marker = path.join(makeTempDir("foundry-diff-marker-"), "ran");
    const driver = path.join(makeTempDir("foundry-diff-driver-"), "driver.sh");
    writeFileSync(driver, `#!/bin/sh\ntouch '${marker}'\necho hijacked\n`);
    chmodSync(driver, 0o755);
    git(dir, ["config", "diff.external", driver]);
    write(dir, "a.txt", "two\n");

    const state = await captureRepoState(dir, ["diff"]);
    expect(state.diff).toContain("+two");
    expect(state.diff).not.toContain("hijacked");
    expect(existsSync(marker)).toBe(false);
  });
});

describe("captureRepoState abort", () => {
  it("rejects a pre-aborted signal before running git", async () => {
    const dir = makeTempDir();
    const controller = new AbortController();
    controller.abort();
    const error = await failureOf(captureRepoState(dir, "all", { signal: controller.signal }));
    expect(error.name).toBe("AbortError");
    expect(error.code).toBeUndefined();
  });

  it("rejects with AbortError while a command is running", async () => {
    const dir = initRepo();
    const shimDir = makeTempDir("foundry-git-shim-");
    const shim = path.join(shimDir, "git");
    writeFileSync(shim, "#!/bin/sh\nexec sleep 5\n");
    chmodSync(shim, 0o755);
    vi.stubEnv("PATH", `${shimDir}${path.delimiter}${process.env.PATH ?? ""}`);

    const controller = new AbortController();
    const promise = captureRepoState(dir, "all", {
      signal: controller.signal,
      timeoutMs: 10_000,
    });
    setTimeout(() => controller.abort(), 25);
    const error = await failureOf(promise);
    expect(error.name).toBe("AbortError");
    expect(error.code).toBeUndefined();
  });
});
