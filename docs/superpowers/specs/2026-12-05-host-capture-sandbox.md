# Host-Side Repository-Capture Sandbox — Design

**Date:** 2026-12-05
**Status:** Accepted
**Roadmap item:** H11
**Extends:** [repo-state artifacts](2026-12-02-repo-state-artifacts-design.md)

---

## 1. Intent

The repo-state design deliberately rejected capture in embedded and client mode:
running Git on an agent-written worktree on the host is host code execution and
host file disclosure. H11 adds capture for those modes without giving up that
boundary: the repository is captured in a one-shot, networkless, read-only
sandbox container instead of on the host.

The host still never runs Git on the worktree, embedded/client capture does not
require the full isolated executor, and a failed sandbox fails the run closed
with `REPO_STATE_FAILED`.

## 2. Behaviour

`StepDescriptor.capture` and `RunInput.capture` now work in every runtime mode:

- **Isolated** keeps the existing in-container capture over the authenticated
  control socket; nothing changes.
- **Embedded and client** run the capture CLI from the locally built isolated
  image in a one-shot container after a successful attempt.
- An **unreachable sandbox** (no container CLI, missing image, non-zero exit,
  timeout, invalid output) fails the run with `REPO_STATE_FAILED`; capture is
  never skipped or replaced with a stale object.
- Aborting the run or its duration deadline kills the capture container and maps
  to the existing abort/deadline path, not to `REPO_STATE_FAILED`.
- The workflow preflight no longer rejects capture outside isolated mode; an
  invalid selection is still `INVALID_DESCRIPTOR` before `run.started`.

## 3. Configuration

Embedded and client runtime options gain an optional `captureSandbox`:

```ts
runtime: {
  mode: "embedded",
  captureSandbox: {
    containerCommand: "docker",       // default
    image: "foundry/isolated:dev",    // default; build with `mise run isolated-image`
    timeoutMs: 15_000,                // default, 1..120000
  },
}
```

The defaults match isolated mode, so a host that already uses the image needs no
extra configuration. `captureSandbox` is ignored in isolated mode (which uses its
own executor) and never used unless a run or step opts into capture.

## 4. Sandbox invocation

For each capture the host runs:

```
docker run --rm --pull=never --label foundry.capture=true --name foundry-capture-<random>
  --network none --read-only
  --tmpfs /tmp:rw,noexec,nosuid,size=64m
  --cap-drop ALL --security-opt no-new-privileges --pids-limit 128
  --user <host uid>:<host gid>
  --entrypoint node
  -v <realpath of run directory>:/workspace:ro
  -w /workspace
  <image> /opt/foundry/captureCli.js <capture-selection-json> /workspace <timeout-ms>
```

`captureCli.js` is a small wrapper around the existing
`isolated/src/repoCapture.ts` module. It applies the same fixed Git environment
and read-only commands as isolated capture: porcelain status, untracked list,
`HEAD`/tree resolution and a capped diff, with external diff, textconv, hooks,
global/system config and optional locks disabled.

The host caps stdout at 16 MiB, validates the parsed `RepoState` shape, and
treats every failure as untrusted input. The capture container receives no
provider credentials, no control token, no IPC sockets and no network; the
repository mount is read-only, so Git cannot write the index, locks or worktree.

## 5. Why this is a boundary

- Repository configuration, attributes, hooks, filters, `commondir`, alternates
  and local includes are interpreted inside the container, where the agent
  already executes in isolated mode and where an embedded agent's host rights do
  not apply.
- `--network none` removes the container's network; there is no proxy, no
  credentials and no host socket.
- `--read-only` plus a read-only bind mount means a hostile repository cannot
  modify the worktree or persist data through capture. `/tmp` is a size-bounded
  tmpfs.
- Dropping capabilities and enabling `no-new-privileges`, with a non-root host
  uid where available, keeps the container from gaining privileges.
- The container runs a fixed CLI over a fixed command set, not arbitrary Git
  options supplied by the agent.

This is a separate sandbox from the isolated executor: it does not start the
OpenCode server, mount the IPC directory or load repository OpenCode config.

## 6. Residual risks

- **The image and container runtime are trusted.** A compromised Docker daemon,
  a malicious `captureSandbox.image` or a tampered `docker` binary defeats the
  boundary. The caller controls this configuration, as with isolated mode.
- **Capture is not tamper-evident.** The agent owns the workspace and can rewrite
  history, hide changes or alter Git output before capture. Status and diff can
  contain secrets and flow into artifacts and later model calls.
- **Concurrent mutation.** In embedded/client mode the agent runs on the same
  worktree; a write between the successful attempt and capture is visible. The
  read-only mount prevents capture itself from writing.
- **Docker/Podman is required.** Hosts without a working container CLI cannot
  capture in embedded/client mode. This is fail-closed, not a fallback to host
  Git.
- **Client mode reads the host directory.** In client mode the run's `directory`
  is a host path (the remote server may have a different checkout or no access to
  it). Capture reports the host directory the caller named, not the server's
  filesystem.
- **Image freshness.** The capture CLI is only present in images built from this
  source, and `--pull=never` prevents Docker from contacting a registry for a
  missing image. A stale or missing image fails with `REPO_STATE_FAILED` instead
  of silently producing a different shape or running a registry image.

## 7. Non-goals

- Running Git on the host, even with hardened configuration.
- Capturing subdirectory or parent-repository roots (unchanged from H9).
- A general-purpose command sandbox for embedded/client mode; `runCommand`
  keeps its existing trust domain.
- Commits, index mutation or working-tree hashing (unchanged from H9).
