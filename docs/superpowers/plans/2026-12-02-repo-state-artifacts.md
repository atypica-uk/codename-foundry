# Repo-State Artifacts (H9) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an isolated workflow step capture its repository state (HEAD, tree, status, diff) as a structured `<step.id>.repo` artifact, opt-in and harness-run.

**Architecture:** Capture runs inside the agent container (`isolated/src/repoCapture.ts`) and is served over the authenticated control socket (`POST /repo-state`). The host threads `RunInput.capture` through the isolated attempt, returns `RunResult.repo`, and the workflow stores/emits the artifact. Embedded/client reject capture; the host never runs Git on the worktree.

**Tech Stack:** TypeScript, Node `spawn`, Vitest, Git, mise, Docker.

**Spec:** `docs/superpowers/specs/2026-12-02-repo-state-artifacts-design.md`

**Delivery:** five tasks as small PRs (image module, control endpoint/client, run wiring, workflow integration, gated+docs).

## Global Constraints

- Isolated mode only. `RunInput.capture` / `StepDescriptor.capture` in embedded or client mode → `INVALID_DESCRIPTOR`. Expose `Foundry.mode`.
- Opt-in: `capture?: RepoCapture[] | "all"`; known, non-empty, unique or `"all"`. No capture otherwise. No commits.
- Artifact `<step.id>.repo`; `RepoState` per spec §4; `status`/`dirty`/`changedFiles` always; `head`/`tree`/`diff` only when requested; `diff: ""` when clean; `truncated` only when exceeded; status paths relative to the run directory.
- Repository root must equal the realpath of the run directory (`rev-parse --show-toplevel`); otherwise `REPO_STATE_FAILED`.
- Git (inside the container): `spawn`, no shell, stdin ignored, stderr capped, 5 s per command; `GIT_CONFIG_GLOBAL/SYSTEM=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_PAGER=cat`, `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0`; `-c safe.directory=<dir> -c core.hooksPath=/dev/null -c core.fsmonitor=false -c credential.helper= -c core.fileMode=true -c status.showUntrackedFiles=normal -c diff.ignoreSubmodules=none -c core.attributesFile=/dev/null`; `--no-ext-diff --no-textconv --no-color`; scrubbed `GIT_*`/`SSH_*`/proxy/credential env.
- Commands: `status --porcelain=v1 -z --untracked-files=normal --ignore-submodules=none` (4 MiB cap, configurable `statusLimitBytes`); `ls-files --others --exclude-standard` (4 MiB cap); `rev-parse --verify --quiet HEAD` (exit 1 = unborn); `rev-parse HEAD`/`HEAD^{tree}`; `diff ... HEAD` or the empty tree from `git hash-object -t tree --stdin` (SHA-1/SHA-256); diff 1 MiB streamed cap → `truncated: true`, kill is expected.
- Failure → `REPO_STATE_FAILED`, no artifact. Capture accepts the run signal; abort maps to the run's abort path (not a capture failure).
- `capture` rejected in `parallel`; loops capture after that step per iteration, last executed wins. Reserved `<id>.repo` names; no `produces.name` collision (including own); reserved names consumable only after the producing step; `workflow.output` may reference them. Raw descriptors re-validated at `streamWorkflow`.
- `artifact.captured` is emitted before `step.completed`, no `parallelID`.
- No comments beyond JSDoc; no new deps.

## Review Focus

- The host never runs Git on the agent worktree; malicious metadata can only execute inside the jail.
- No partial/stale object on failure; abort is not misreported as `REPO_STATE_FAILED`.
- Unborn (SHA-1 and SHA-256), truncation resolves, status cap/timeout fail, rename/untracked/binary handled.
- Root==run-dir, directory confined to `/workspace`, body/auth validation on the endpoint.
- Artifact/event ordering, reserved names and consumes ordering, loop/parallel/client/embedded rules, caught capture errors, fakes updated for `mode`.

---

### Task 1: Container capture module

**Files:**
- Create: `isolated/src/repoCapture.ts`
- Test: `test/isolated/repoCapture.test.ts`

**Interfaces:**
- `RepoCapture`, `RepoState` per spec §4.
- `captureRepoState(directory: string, capture: RepoCapture[] | "all", options?: { signal?: AbortSignal; timeoutMs?: number; diffLimitBytes?: number; statusLimitBytes?: number }): Promise<RepoState>`.
- Self-contained (node builtins only) so the image can copy the compiled file; throw an error with `code: "REPO_STATE_FAILED"`.

- [ ] Tests (real Git fixtures under `os.tmpdir()`): non-repo/root mismatch; clean, modified, staged, untracked listed and not in diff, rename (status + changedFiles), binary; unborn `diff`/`all` for SHA-1 and SHA-256 (no head/tree, empty-tree diff); diff truncation including a UTF-8 boundary resolves; status cap/timeout/non-zero fail; fixed config and scrubbed `GIT_*` ignored; abort.
- [ ] Implement.
- [ ] Commit `feat(isolated): capture repository state in the container`.

---

### Task 2: Control endpoint and host client

**Files:**
- Modify: `isolated/src/control.ts`, `isolated/Dockerfile`, `src/runtime/isolated/controlClient.ts`
- Test: `test/isolated/control.test.ts`, `test/runtime/isolated/controlClient.test.ts`, `test/isolated/image.test.ts`

**Interfaces:**
- `POST /repo-state` (HMAC + Bearer), body `{ directory, capture }`; `directory` absolute and realpath-contained in `/workspace`; validate capture shape; return `RepoState`; errors `{ code, message }` with 400/401/500.
- Control client `captureRepoState(directory, capture, signal)` with short timeout; abort → `AbortError`; auth/status/transport → environment `RUN_FAILED`.
- Dockerfile builds/checks/copies `repoCapture.js`; image test synthetic root copies it.

- [ ] Tests: auth required; unknown route; malformed body; directory outside `/workspace`, traversal, symlink escape; invalid capture; success round-trip; error mapping; client abort/timeout; Dockerfile/image copy.
- [ ] Implement.
- [ ] Commit `feat(isolated): serve repo-state capture over the control channel`.

---

### Task 3: Isolated run wiring

**Files:**
- Modify: `src/runtime/foundry.ts`, `src/runtime/events.ts`, `src/runtime/errors.ts`, `src/index.ts`
- Test: `test/runtime/isolated/wiring.test.ts`, `test/runtime/foundry.test.ts`

**Interfaces:**
- `RunInput.capture?: RepoCapture[] | "all"`; `RunResult.repo?: RepoState`.
- `Foundry.mode: "embedded" | "client" | "isolated"`.
- Validate capture early; non-isolated → `INVALID_DESCRIPTOR` `run.failed`.
- After a successful attempt (before `run.completed`), call the control client with the container `directory` and `input.signal`; set `result.repo`. On failure → `run.failed` `REPO_STATE_FAILED`; if aborted → aborted result, no capture. Retries capture only the successful attempt. No capture by default (zero control calls).

- [ ] Tests: mode for all three; capture after success; `repo` in the result; failure event/code with no `repo`; abort skips capture and is not a capture failure; retry captures the successful attempt; no capture → no call; embedded/client reject before starting the executor.
- [ ] Implement; JSDoc/exports.
- [ ] Commit `feat(runtime): return repository state from isolated runs`.

---

### Task 4: Workflow API, validation and integration

**Files:**
- Modify: `src/orchestration/workflow.ts`, `src/orchestration/run.ts`, `src/orchestration/events.ts`, `src/index.ts`
- Test: `test/orchestration/workflow.test.ts`, `test/orchestration/run.test.ts`, `test/orchestration/events.test.ts`, `test/factory-workflow.test.ts`

**Interfaces:**
- `StepDescriptor.capture?: RepoCapture[] | "all"`; `WorkflowEvent.artifact.captured`.
- `defineWorkflow`: validate capture; reject in parallel; reserve `<id>.repo`; reject `produces.name` collisions; make reserved names available to `consumes` only after the producing step; allow in `workflow.output`.
- `streamWorkflow`: re-validate raw descriptors at entry.
- `executeStep`: preflight `foundry.mode !== "isolated"` → `INVALID_DESCRIPTOR` before `step.started`; pass `capture` to `foundry.stream`; on `result.repo` store `<step.id>.repo`, emit `artifact.captured`, then `step.completed`; catch capture errors → `step.failed` `REPO_STATE_FAILED` (no artifact).
- `FoundryErrorCode` gains `REPO_STATE_FAILED` if not already added in Task 3.

- [ ] Tests: mode fakes; artifact/consumes/output; event order; no capture; invalid capture; self/cross-step collisions; parallel rejection (defined and raw); embedded/client rejection before `step.started`; capture failure `step.failed`/`workflow.failed`; loop overwrite and skipped final iteration; capture does not alter the step artifact; reserved-name ordering (an earlier `consumes` of a later repo artifact is rejected).
- [ ] Implement; JSDoc/exports.
- [ ] Commit `feat: add opt-in repo-state artifacts to workflow steps`.

---

### Task 5: Gated isolated test, docs, threat model, roadmap

**Files:**
- Modify: `test/integration/isolated.test.ts`
- Modify: `docs/guide/workflows.md`, `docs/guide/control-flow.md`, `docs/guide/runtime.md`, `docs/security/threat-model.md`, `SECURITY.md` if needed, `docs/roadmap.md`, `docs/isolated-executor-followups.md`

- [ ] Gated: seed a committed tracked file, have the scripted write modify it, capture `all`; assert `dirty`, changed file, diff contains the change, `result.repo`, the `<id>.repo` artifact, and normal teardown. Keep existing tests.
- [ ] Docs: `StepDescriptor.capture`/`RunInput.capture` (fields, artifact name, event, unborn/truncation/failure, reserved names, loop/parallel rules, isolated-only); `Foundry.mode`; note diffs/status are sensitive and capture is best-effort, not tamper-evident.
- [ ] Threat model/SECURITY: host never runs Git on the worktree; hostile metadata executes only in the jail; capture is convenience, not attestation; artifacts may contain secrets; add `artifact.captured` to the relevant threats; embedded/client unsupported.
- [ ] Roadmap/follow-ups: H9 Done with PRs; persist the deferred embedded-mode capture and tamper-evidence limits with named locations; do not cite FUP-14.
- [ ] Run `mise run test && mise run typecheck && mise run typecheck-isolated && mise run build && mise run test-examples && mise run docs-check` and `mise run test-isolated-integration`; regenerate docs.
- [ ] Commit `test+docs: prove and document repo-state artifacts`.

---

## Self-Review

**Spec coverage:** container module → Task 1; endpoint/client/image → Task 2; run threading/mode → Task 3; workflow/validation/events/reserved names → Task 4; gated/docs/threat model/roadmap → Task 5.

**Placeholder scan:** No TBD/TODO.

**Review Focus coverage:** host never runs Git → Tasks 1–2; directory confinement/auth → Task 2; abort/failure/retry → Task 3; ordering/reserved names/loop/parallel/mode → Task 4; end-to-end/sensitive artifacts/deferred items → Task 5.
