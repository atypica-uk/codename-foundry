import { describe, expect, it } from "vitest";
import {
  captureRepoStateInSandbox,
  DEFAULT_HOST_CAPTURE_TIMEOUT_MS,
  hostCaptureArgs,
  MAX_HOST_CAPTURE_TIMEOUT_MS,
  resolveHostCaptureConfig,
} from "../../src/runtime/hostCapture";
import type {
  ContainerRunResult,
  ContainerRunner,
} from "../../src/runtime/isolated/container";
import type { RepoState } from "../../src/runtime/repoState";

const state: RepoState = {
  head: "abc",
  dirty: true,
  status: " M a",
  changedFiles: ["a"],
  diff: "diff",
};

const config = resolveHostCaptureConfig();

function fakeRunner(
  result: ContainerRunResult | ((args: readonly string[]) => Promise<ContainerRunResult>),
) {
  const calls: string[][] = [];
  const runner: ContainerRunner = async (args) => {
    calls.push([...args]);
    return typeof result === "function" ? result(args) : result;
  };
  return { runner, calls };
}

function ok(stdout: string): ContainerRunResult {
  return { stdout, stderr: "", code: 0 };
}

describe("resolveHostCaptureConfig", () => {
  it("defaults to docker, the isolated image and 15 seconds", () => {
    expect(config).toEqual({
      command: "docker",
      image: "foundry/isolated:dev",
      timeoutMs: DEFAULT_HOST_CAPTURE_TIMEOUT_MS,
    });
  });

  it("accepts overrides", () => {
    expect(
      resolveHostCaptureConfig({
        containerCommand: "podman",
        image: "example/capture:1",
        timeoutMs: 1_000,
      }),
    ).toEqual({ command: "podman", image: "example/capture:1", timeoutMs: 1_000 });
  });

  it.each([
    [{ containerCommand: "" }],
    [{ image: "  " }],
    [{ timeoutMs: 0 }],
    [{ timeoutMs: 1.5 }],
    [{ timeoutMs: MAX_HOST_CAPTURE_TIMEOUT_MS + 1 }],
  ])("rejects invalid config %j", (options) => {
    expect(() => resolveHostCaptureConfig(options)).toThrowError(
      expect.objectContaining({ code: "INVALID_DESCRIPTOR" }),
    );
  });
});

describe("hostCaptureArgs", () => {
  it("mounts read-only with no network, capabilities or privileges", () => {
    const args = hostCaptureArgs("/srv/repo", ["head"], config, "capture-1", 1000, 1000);

    expect(args.slice(0, 12)).toEqual([
      "run",
      "--rm",
      "--pull=never",
      "--label",
      "foundry.capture=true",
      "--name",
      "capture-1",
      "--network",
      "none",
      "--read-only",
      "--tmpfs",
      "/tmp:rw,noexec,nosuid,size=64m",
    ]);
    expect(args).toContain("--pull=never");
    expect(args).toContain("--cap-drop");
    expect(args).toContain("ALL");
    expect(args).toContain("no-new-privileges");
    expect(args).toContain("--user");
    expect(args).toContain("1000:1000");
    expect(args).toContain("--entrypoint");
    expect(args[args.indexOf("--entrypoint") + 1]).toBe("node");
    expect(args).toContain("/srv/repo:/workspace:ro");
    expect(args).toContain("/opt/foundry/captureCli.js");
    expect(args).toContain(JSON.stringify(["head"]));
    expect(args.at(-1)).toBe(String(config.timeoutMs));
  });

  it("omits --user when the platform has no uid", () => {
    const args = hostCaptureArgs("/srv/repo", "all", config, "capture-1");

    expect(args).not.toContain("--user");
  });
});

describe("captureRepoStateInSandbox", () => {
  it("returns a validated state from the container", async () => {
    const { runner, calls } = fakeRunner(ok(JSON.stringify(state)));

    const result = await captureRepoStateInSandbox({
      directory: process.cwd(),
      capture: "all",
      config,
      runner,
    });

    expect(result).toEqual(state);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe("run");
    expect(calls[0]).toContain(`${process.cwd()}:/workspace:ro`);
  });

  it("maps a non-zero exit to REPO_STATE_FAILED", async () => {
    const { runner } = fakeRunner({ stdout: "", stderr: "no such image", code: 125 });

    await expect(
      captureRepoStateInSandbox({
        directory: process.cwd(),
        capture: "all",
        config,
        runner,
      }),
    ).rejects.toMatchObject({ code: "REPO_STATE_FAILED", message: /no such image/ });
  });

  it("maps invalid JSON and invalid shapes to REPO_STATE_FAILED", async () => {
    for (const stdout of ["not json", JSON.stringify({ dirty: "yes" })]) {
      const { runner } = fakeRunner(ok(stdout));
      await expect(
        captureRepoStateInSandbox({
          directory: process.cwd(),
          capture: "all",
          config,
          runner,
        }),
      ).rejects.toMatchObject({ code: "REPO_STATE_FAILED" });
    }
  });

  it("maps a runner failure to REPO_STATE_FAILED", async () => {
    const { runner } = fakeRunner(async () => {
      throw new Error("spawn docker ENOENT");
    });

    await expect(
      captureRepoStateInSandbox({
        directory: process.cwd(),
        capture: "all",
        config,
        runner,
      }),
    ).rejects.toMatchObject({ code: "REPO_STATE_FAILED", message: /ENOENT/ });
  });

  it("maps a container timeout to REPO_STATE_FAILED", async () => {
    const { runner } = fakeRunner(async () => {
      throw new Error("command timed out after 30000ms");
    });

    await expect(
      captureRepoStateInSandbox({
        directory: process.cwd(),
        capture: "all",
        config,
        runner,
      }),
    ).rejects.toMatchObject({ code: "REPO_STATE_FAILED", message: /timed out/ });
  });

  it("clips oversized sandbox stderr in the failure message", async () => {
    const { runner } = fakeRunner({
      stdout: "",
      stderr: "x".repeat(10_000),
      code: 1,
    });

    await expect(
      captureRepoStateInSandbox({
        directory: process.cwd(),
        capture: "all",
        config,
        runner,
      }),
    ).rejects.toMatchObject({
      code: "REPO_STATE_FAILED",
      message: expect.stringMatching(/x{4096}…/),
    });
  });

  it("fails when the directory is not accessible", async () => {
    const { runner } = fakeRunner(ok(JSON.stringify(state)));

    await expect(
      captureRepoStateInSandbox({
        directory: "/definitely/not/a/repository",
        capture: "all",
        config,
        runner,
      }),
    ).rejects.toMatchObject({ code: "REPO_STATE_FAILED" });
  });

  it("kills the container and rejects when aborted", async () => {
    const controller = new AbortController();
    let resolveRun!: (result: ContainerRunResult) => void;
    const pending = new Promise<ContainerRunResult>((resolve) => {
      resolveRun = resolve;
    });
    const { runner, calls } = fakeRunner(async (args) => {
      if (args[0] === "kill") {
        resolveRun({ stdout: "", stderr: "", code: 137 });
        return { stdout: "", stderr: "", code: 0 };
      }
      return pending;
    });

    const capture = captureRepoStateInSandbox({
      directory: process.cwd(),
      capture: "all",
      config,
      runner,
      signal: controller.signal,
    });
    controller.abort();

    await expect(capture).rejects.toMatchObject({ name: "AbortError" });
    expect(calls.some((args) => args[0] === "kill")).toBe(true);
  });

  it("rejects before starting a container when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { runner, calls } = fakeRunner(ok(JSON.stringify(state)));

    await expect(
      captureRepoStateInSandbox({
        directory: process.cwd(),
        capture: "all",
        config,
        runner,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toEqual([]);
  });
});
