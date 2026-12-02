# Repo-State Artifacts (H9) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an isolated workflow step capture its repository state (HEAD, tree, status, diff) as a structured `<step.id>.repo` artifact, opt-in and harness-run.

**Architecture:** Capture runs inside the agent container (`isolated/src/repoCapture.ts`) and is served over the authenticated control socket (`POST /repo-state`). The host threads `RunInput.capture` through the isolated attempt, returns `RunResult.repo`, and the workflow stores/emits the artifact. Embedded/client reject capture; the host never runs Git on the worktree.

**Tech Stack:** TypeScript, Node `spawn`, Vitest, Git, mise, Docker.

**Spec:** `docs/superpowers/specs/2026-12-02-repo-state-artifacts-design.md`

**Delivery:** five tasks as small PRs (capture modules, control endpoint/client, run wiring, workflow integration, gated+docs).

## Global Constraints

- Isolated mode only. `RunInput.capture` / `StepDescriptor.capture` in embedded or client mode → `INVALID_DESCRIPTOR`. Expose `Foundry.mode`.
- Opt-in: `capture?: RepoCapture[] | "all"`; known, non-empty, unique or `"all"`. No capture otherwise. No commits.
- Host types in `src/runtime/repoState.ts`: `RepoCapture`, `RepoState`, `validateRepoCapture`, and a response validator. The container module defines structurally compatible types and is validated by the host client.
- Artifact `<step.id>.repo`; `RepoState` per spec §4; `status`/`dirty`/`changedFiles` always (non-ignored untracked files); `head`/`tree`/`diff` only when requested; `diff: ""` when clean; `truncated` only when exceeded; status paths relative to the run directory.
- Repository root must equal the realpath of the run directory (`rev-parse --show-toplevel`); otherwise `REPO_STATE_FAILED`.
- Git (inside the container): `spawn`, no shell, stdin ignored, stderr capped at 64 KiB, each command `min(5 s, remaining)`; total `captureTimeoutMs` (default 15 s). `GIT_CONFIG_GLOBAL/SYSTEM=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_PAGER=cat`, `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0`; `-c safe.directory=<dir> -c core.hooksPath=/dev/null -c core.fsmonitor=false -c credential.helper= -c core.fileMode=true -c status.showUntrackedFiles=normal -c diff.ignoreSubmodules=none -c core.attributesFile=/dev/null`; `--no-ext-diff --no-textconv --no-color`; scrubbed `GIT_*`/`SSH_*`/proxy/credential env.
- Commands: `rev-parse --verify --quiet HEAD` **always** (exit 1 = unborn, other failures fail); `status --porcelain=v1 -z --untracked-files=normal --ignore-submodules=none` (4 MiB cap); `ls-files --others --exclude-standard -z` (4 MiB cap); `rev-parse HEAD`/`HEAD^{tree}` when born and requested; `diff ... HEAD` or the empty tree from `git hash-object -t tree --stdin` (SHA-1/SHA-256), streamed 1 MiB cap → `truncated: true`, kill is expected.
- Failure → `REPO_STATE_FAILED`, no artifact. Capture accepts the run signal; abort maps to the run's abort path (not a capture failure). A timeout is a capture failure.
- Control endpoint: `POST /repo-state`, HMAC + Bearer; body `{ directory, capture }`; `directory` absolute and realpath-contained in a configurable `workspaceRoot` (default `/workspace`); errors `{ error: string }`; `ControlClientOptions` gains `captureTimeoutMs` (default 15 s, passed by the runtime); the client caps the response at 16 MiB and validates the shape; every failure maps to `REPO_STATE_FAILED` (abort excepted). Server and client timeouts derive from `captureTimeoutMs`.
- `capture` rejected in `parallel`; loops capture after that step per iteration, last executed wins. Reserved `<id>.repo` names; no `produces.name` collision (including own); reserved names consumable only after the producing step; `workflow.output` may reference them. Raw descriptors re-validated at `streamWorkflow`.
- `artifact.captured` is emitted before `step.completed`, no `parallelID`.
- No comments beyond JSDoc; no new deps.
- Every task ends with the checks named in that task.

## Review Focus

- The host never runs Git on the agent worktree; malicious metadata can only execute inside the jail.
- No partial/stale object on failure; abort is not misreported as `REPO_STATE_FAILED`; timeouts are.
- Unborn (SHA-1 and SHA-256), truncation resolves, status/untracked caps fail, rename/newline/untracked/binary handled.
- Root==run-dir, directory confined to `workspaceRoot`, body/auth/response validation, sizes and deadlines.
- Artifact/event ordering, reserved names and consumes ordering, loop/parallel/mode rules, fakes updated, existing `run.failed`→`step.failed` mapping reused.

---

### Task 1: Capture modules (host types + container implementation)

**Files:**
- Create: `src/runtime/repoState.ts`, `isolated/src/repoCapture.ts`
- Modify: `src/index.ts`
- Test: `test/runtime/repoState.test.ts`, `test/isolated/repoCapture.test.ts`

**Interfaces:**
- `src/runtime/repoState.ts`: `RepoCapture`, `RepoState`, `validateRepoCapture(value): RepoCapture[] | "all"`, `isRepoState(value): value is RepoState` (shape validation for the control response).
- `isolated/src/repoCapture.ts`: structurally compatible `RepoCapture`/`RepoState`; `captureRepoState(directory, capture, options?: { signal?; timeoutMs?; diffLimitBytes?; statusLimitBytes? })`; throws an error with `code: "REPO_STATE_FAILED"`; self-contained (node builtins only) so the image can copy the compiled file.

- [ ] Tests for the host types/validators (known/non-empty/unique/`"all"`, unknown fields, malformed shapes).
- [ ] Tests for the container module (real Git fixtures under `os.tmpdir()`): non-repo/root mismatch; clean, modified, staged, untracked listed and not in diff, rename (status + changedFiles), filename with a newline (`-z`), binary; unborn `diff`/`all` for SHA-1 and SHA-256; diff truncation including a UTF-8 boundary resolves; status cap/untracked cap/total timeout/non-zero fail; fixed config and scrubbed `GIT_*` ignored; abort.
- [ ] Implement; export types/validators.
- [ ] `mise run test && mise run typecheck && mise run typecheck-isolated`.
- [ ] Commit `feat: add repository state capture types and container implementation`.

---

### Task 2: Control endpoint and host client

**Files:**
- Modify: `isolated/src/control.ts`, `isolated/Dockerfile`, `src/runtime/isolated/controlClient.ts`
- Test: `test/isolated/control.test.ts`, `test/isolated/image.test.ts`, `test/runtime/isolated/controlClient.test.ts`, `test/runtime/isolated/wiring.test.ts`

**Interfaces:**
- `ControlServerOptions` gains `workspaceRoot` (default `/workspace`) and `captureTimeoutMs` (default 15 s); the HTTP socket/request timeout is raised to `max(requestTimeoutMs, captureTimeoutMs + 5000)` so capture can reply.
- `POST /repo-state`: HMAC + Bearer; validate body and `directory` (absolute, realpath inside `workspaceRoot`); validate `capture`; run the container capture; 200 `RepoState`; 400/401/500 `{ error }`.
- `ControlClientOptions` gains `captureTimeoutMs` (default 15 s, passed by the runtime). Control client `captureRepoState(directory, capture, signal)` with a request timeout of `captureTimeoutMs + 5000`; abort → `AbortError`; all other failures (transport, auth, status, timeout, invalid JSON/shape, oversize > 16 MiB) → `REPO_STATE_FAILED` environment error.
- Add `captureRepoState` to the fake `ControlClient` objects in `test/runtime/isolated/wiring.test.ts`.
- Dockerfile builds/checks/copies `repoCapture.js`; image test synthetic root copies it.

- [ ] Tests: auth required; unknown route; malformed body; directory outside `workspaceRoot`, traversal, symlink escape; invalid capture; success round-trip; response-shape and 16 MiB size rejection; slow capture within the deadline; error mapping to `REPO_STATE_FAILED`; client abort/timeout; Dockerfile/image copy.
- [ ] Implement.
- [ ] `mise run test && mise run typecheck && mise run typecheck-isolated`.
- [ ] Commit `feat(isolated): serve repo-state capture over the control channel`.

---

### Task 3: Isolated run wiring and mode

**Files:**
- Modify: `src/runtime/foundry.ts`, `src/runtime/events.ts`, `src/runtime/errors.ts`, `src/index.ts`
- Test: `test/runtime/isolated/wiring.test.ts`, `test/runtime/foundry.test.ts`, `test/orchestration/run.test.ts`, `test/factory-workflow.test.ts`

**Interfaces:**
- `RunInput.capture?: RepoCapture[] | "all"`; `RunResult.repo?: RepoState`.
- `Foundry.mode: "embedded" | "client" | "isolated"` (required; update the `Foundry` literals in `test/orchestration/run.test.ts` and `test/factory-workflow.test.ts`).
- Validate capture early; non-isolated → `INVALID_DESCRIPTOR` `run.failed`.
- After a successful attempt (before `run.completed`), call `controlClient.captureRepoState(directory, capture, input.signal)` and set `result.repo`. On failure: if the signal is aborted → aborted result (no capture); otherwise `run.failed` with `REPO_STATE_FAILED` (no `repo`). Retries capture only the successful attempt. No capture → zero control calls.

- [ ] Tests: mode for all three; capture after success; `repo` in the result; failure event/code with no `repo`; abort skips capture and is not a capture failure; timeout becomes `REPO_STATE_FAILED`; retry captures the successful attempt; no capture → no call; embedded/client reject before starting the executor.
- [ ] Implement; JSDoc/exports.
- [ ] `mise run test && mise run typecheck`.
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
- `executeStep`: preflight `foundry.mode !== "isolated"` → `INVALID_DESCRIPTOR` before `step.started`; pass `capture` to `foundry.stream`; on `result.repo` store `<step.id>.repo`, emit `artifact.captured`, then `step.completed`. Capture failures arrive as `run.failed` `REPO_STATE_FAILED` and use the existing `run.failed` → `step.failed` mapping; no separate catch is added.

- [ ] Tests: mode fakes; artifact/consumes/output; event order; no capture; invalid capture; self/cross-step collisions; parallel rejection (defined and raw); embedded/client rejection before `step.started`; capture failure `step.failed`/`workflow.failed`; loop overwrite and skipped final iteration; capture does not alter the step artifact; an earlier `consumes` of a later repo artifact is rejected.
- [ ] Implement; JSDoc/exports.
- [ ] `mise run test && mise run typecheck`.
- [ ] Commit `feat: add opt-in repo-state artifacts to workflow steps`.

---

### Task 5: Gated isolated test, docs, threat model, roadmap

**Files:**
- Modify: `test/integration/isolated.test.ts`
- Modify: `docs/guide/workflows.md`, `docs/guide/control-flow.md`, `docs/guide/runtime.md`, `docs/security/threat-model.md`, `SECURITY.md` if needed, `docs/roadmap.md`, `docs/isolated-executor-followups.md`

- [ ] Gated: seed a committed tracked file, have the scripted write modify it, capture `all`; assert `dirty`, changed file, diff contains the change, `result.repo`, the `<id>.repo` artifact, and normal teardown. Keep existing tests.
- [ ] Docs: `StepDescriptor.capture`/`RunInput.capture` (fields, artifact name, event, unborn/truncation/failure, reserved names, loop/parallel rules, isolated-only); `Foundry.mode`; note diffs/status are sensitive and capture is best-effort, not tamper-evident.
- [ ] Threat model/SECURITY: host never runs Git on the worktree; hostile metadata executes only in the jail and cannot reach host paths beyond the container's mounts; capture is convenience, not attestation; the host validates the response; artifacts may contain secrets; embedded/client unsupported.
- [ ] Roadmap/follow-ups: H9 Done with PRs; persist embedded-mode capture, tamper-evidence limits, and any residual (e.g. server-side abort of an in-flight capture) with named locations; do not cite FUP-14.
- [ ] Run `mise run test && mise run typecheck && mise run typecheck-isolated && mise run build && mise run test-examples && mise run docs-check` and `mise run test-isolated-integration`; regenerate docs.
- [ ] Commit `test+docs: prove and document repo-state artifacts`.

---

## Self-Review

**Spec coverage:** host types/validators + container module → Task 1; endpoint/client/timeout/caps/image/fakes → Task 2; run threading/mode/fakes → Task 3; workflow/validation/events/reserved names → Task 4; gated/docs/threat model/roadmap → Task 5.

**Placeholder scan:** No TBD/TODO.

**Review Focus coverage:** host never runs Git → Tasks 1–2; confinement/auth/response validation → Task 2; abort/failure/retry → Task 3; ordering/reserved names/loop/parallel/mode → Task 4; end-to-end/sensitive artifacts/deferred items → Task 5.
