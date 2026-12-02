# Repo-State Artifacts (H9) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a workflow step capture its repository state (HEAD, tree, status, diff) as a structured `<step.id>.repo` artifact, opt-in and harness-run.

**Architecture:** A host-side `captureRepoState()` that runs read-only Git with an explicit scrubbed environment, hostile-metadata preconditions and streaming caps; `StepDescriptor.capture` validation; `Foundry.mode`; workflow integration (artifact + `artifact.captured` event + `REPO_STATE_FAILED`); gated isolated coverage and docs.

**Tech Stack:** TypeScript, Node `spawn`, Vitest, Git, mise.

**Spec:** `docs/superpowers/specs/2026-12-02-repo-state-artifacts-design.md`

**Delivery:** Task 1 (capture module), Task 2 (workflow API/integration), Task 3 (gated + docs) as three PRs.

## Global Constraints

- Opt-in per step: `capture?: RepoCapture[] | "all"`; no capture otherwise. No commit creation.
- Artifact name `<step.id>.repo`; `RepoState` fields as spec §4; `status`/`dirty`/`changedFiles` always; `head`/`tree`/`diff` only when requested; unborn repo omits head/tree and diffs the empty tree; `diff: ""` when clean; `truncated` only when the cap was exceeded.
- Repository root must be the run directory: `<dir>/.git` is a real directory (not a `gitdir:` file), no parent discovery, no linked worktrees. Otherwise `REPO_STATE_FAILED`.
- Preconditions fail closed: absent/empty `.git/info/attributes`; no local config matching `^(filter\.|core\.worktree|core\.attributesFile|include\.|includeIf\.)`; not bare.
- Git env is explicit: start from `PATH`/`LANG`/`LC_*`/`TMPDIR` only; no inherited `GIT_*`/`SSH_*`/proxy/credentials. `GIT_DIR=<dir>/.git`, `GIT_WORK_TREE=<dir>`, `GIT_CEILING_DIRECTORIES=<parent>`, `GIT_ATTR_SOURCE=<empty tree>`, `GIT_ATTR_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL/SYSTEM=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_PAGER=cat`, `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0`; `GIT_CONFIG_COUNT` keys `safe.directory=<repo root>`, `core.worktree=<dir>`, `core.hooksPath=/dev/null`, `core.fsmonitor=false`, `credential.helper=`, `core.attributesFile=/dev/null`, `status.showUntrackedFiles=normal`, `diff.ignoreSubmodules=none`.
- Commands (spawn, no shell, stdin ignored, stderr capped, 5 s each): `rev-parse --verify --quiet HEAD` (exit 1 = unborn; others fail); `status --porcelain=v1 -z --untracked-files=normal --ignore-submodules=none` (always, 4 MiB cap, configurable `statusLimitBytes`); `ls-files --others` (ignores excludes); `ls-files -v` (lowercase/`S` index flags fail); `rev-parse HEAD`/`HEAD^{tree}` (when requested and born); `diff --no-color --no-ext-diff --no-textconv HEAD` or the empty tree `4b825dc642cb6eb9a060e54bf8d69288fbee4904` (when requested; stream, kill at 1 MiB and resolve `truncated: true`, not a failure).
- `status` is rendered from the NUL records (renames consume both paths); `changedFiles` is the union of status paths and `ls-files --others`, relative to the run directory.
- Failure → `REPO_STATE_FAILED` with no artifact: not a repo/root, hostile metadata, hidden index flags, Git missing, status cap/timeout, other non-zero exits.
- `captureRepoState` accepts the run `AbortSignal`; abort rejects and maps to the run's abort path.
- `capture` rejected inside `parallel` (also for raw descriptors at `streamWorkflow` entry); loops capture after that step each iteration, last executed capture wins. Client mode rejects capture with `INVALID_DESCRIPTOR` before `step.started`.
- Repo artifact names are reserved in the workflow's known artifacts (`consumes`/`workflow.output`); no `produces.name` may collide, including a step's own `<id>.repo`.
- Capture errors are caught by `executeStep` and emitted as `step.failed` `REPO_STATE_FAILED` (plus `workflow.failed`).
- No comments beyond JSDoc; no new deps; every task ends with `mise run test && mise run typecheck`.

## Review Focus

- No host command execution from a hostile worktree (clean/smudge filters, textconv, external diff, hooks, fsmonitor, includes, credential helpers) and no inherited Git env influence.
- No repository redirection or parent discovery: a `.git` file, `core.worktree`, linked worktree, subdirectory or parent repo fails closed.
- No silent hiding: exclude files, `status.showUntrackedFiles=no` and assume-unchanged/skip-worktree flags cannot make work invisible (they fail or are enumerated).
- Capture cannot silently read the wrong repository (client mode) or emit a partial/stale object on failure.
- Unborn repo works; `capture:"all"` doesn't fail on a fresh `git init`; truncation resolves instead of failing; status cap and timeout fail.
- Artifact/event ordering, reserved names, `consumes`/`output`, loop/parallel rules, no capture by default.
- Errors map to `REPO_STATE_FAILED`; every fake updated for `Foundry.mode`; raw descriptors re-validated; capture errors caught.

---

### Task 1: Capture module and hardened Git runner

**Files:**
- Create: `src/orchestration/repoState.ts`
- Modify: `src/runtime/errors.ts`, `src/index.ts`
- Test: `test/orchestration/repoState.test.ts`

**Interfaces:**
- `RepoCapture = "head" | "tree" | "status" | "diff"`, `RepoState` as spec §4.
- `captureRepoState(directory: string, capture: RepoCapture[] | "all", options?: { signal?: AbortSignal; timeoutMs?: number; diffLimitBytes?: number; statusLimitBytes?: number }): Promise<RepoState>`.
- `FoundryErrorCode` gains `REPO_STATE_FAILED`.
- Internal `runGit(args, cwd, options)`/`runGitStreaming(...)` using `spawn`, per-command timeout, streaming caps, killed-process-group handling, scrubbed explicit env and the safe config.
- Internal precondition checks: `.git` directory, `.git/info/attributes`, forbidden local config, bare repo.

- [ ] Tests (temp repos under `os.tmpdir()` outside any repo): non-repo; `.git` file/linked worktree; subdirectory and parent-repo discovery; `core.worktree`, `include.path`/`includeIf`, `filter.*`, `.git/info/attributes` markers must not run and fail; untracked hidden by `.git/info/exclude`/`status.showUntrackedFiles=no` still listed; assume-unchanged/skip-worktree fail; clean committed, modified tracked, staged, untracked listed and not in diff, rename (status + changedFiles), binary diff text; unborn `diff` and `all` (no head/tree, empty-tree diff); diff truncation at the cap including a UTF-8 boundary resolves `truncated: true`; status-cap (`statusLimitBytes`) fails with no object; timeout fails; hostile clean-filter and textconv commands never execute; inherited `GIT_DIR`/`GIT_WORK_TREE`/`SSH_*` ignored; `safe.directory` includes the resolved repo root.
- [ ] Implement; export types/error; regenerate docs.
- [ ] Commit `feat: add hardened repository state capture`.

---

### Task 2: Workflow API, validation and integration

**Files:**
- Modify: `src/runtime/foundry.ts` (`Foundry.mode`), `src/orchestration/workflow.ts`, `src/orchestration/run.ts`, `src/orchestration/events.ts`, `src/index.ts`
- Test: `test/runtime/foundry.test.ts`, `test/orchestration/workflow.test.ts`, `test/orchestration/run.test.ts`, `test/orchestration/events.test.ts`, `test/factory-workflow.test.ts`

**Interfaces:**
- `Foundry.mode: "embedded" | "client" | "isolated"` (read-only).
- `StepDescriptor.capture?: RepoCapture[] | "all"`.
- `WorkflowEvent` gains `artifact.captured { workflowID; stepID; artifact; loopID?; iteration? }` (no `parallelID`).
- `defineWorkflow`: validate `capture` (known, non-empty, unique or `"all"`), reject it on parallel branches, reserve every capturing step's `<id>.repo` in the known set, and reject any `produces.name` (including its own) colliding with a reserved name; allow reserved names in `consumes` and `workflow.output`.
- `streamWorkflow`: validate a raw `WorkflowDescriptor` at entry so the parallel/capture rules cannot be bypassed.
- `executeStep`: preflight client mode before `step.started`; after parsing the step artifact, call `captureRepoState` with `input.signal`, store `<step.id>.repo`, emit `artifact.captured`, then `step.completed`. Catch capture errors and emit `step.failed` `REPO_STATE_FAILED` (no artifact) then `workflow.failed`.

- [ ] Tests: `Foundry.mode` for all three modes and the `factory-workflow` fake; capture artifact in the result, downstream `consumes` and `workflow.output`; event order (`artifact.captured` before `step.completed`); no capture → none; invalid capture, self/cross-step collisions, parallel capture rejected (via `defineWorkflow` and a raw descriptor); client rejection before `step.started`; capture failure `step.failed`/`workflow.failed` with no artifact; capture does not alter the step's own artifact/output; loop tags with a fake that changes the temp repo per iteration (last executed wins) and a final-iteration skip.
- [ ] Implement; JSDoc/exports; regenerate docs.
- [ ] Commit `feat: add opt-in repo-state artifacts to workflow steps`.

---

### Task 3: Gated isolated test, docs, threat model, roadmap

**Files:**
- Modify: `test/integration/isolated.test.ts`
- Modify: `docs/guide/workflows.md`, `docs/guide/control-flow.md`, `docs/guide/runtime.md` (isolated capture note + `Foundry.mode`), `docs/security/threat-model.md`, `SECURITY.md` if needed, `docs/roadmap.md`, `docs/isolated-executor-followups.md`

- [ ] Gated: seed a committed tracked file, have the scripted write modify it, capture `all`; assert `dirty`, changed file, diff contains the change, artifact in `result.artifacts`, `Foundry.mode === "isolated"`, and capture ran on the host. Keep existing tests.
- [ ] Docs: `StepDescriptor.capture` (fields, artifact name, event, unborn/truncation/failure, reserved names, loop/parallel rules, client rejection, root-must-equal-run-directory and hostile-metadata failure modes); `Foundry.mode`; note diffs/status are sensitive and capture is read-only.
- [ ] Threat model/SECURITY: capture runs on the host; repo metadata is untrusted (filters, redirection, index flags) and rejected; status/diff are best-effort, not tamper-evident; repo-state artifacts may contain secrets; add `artifact.captured` to the relevant threats; client capture unsupported.
- [ ] Roadmap: H9 Done with PRs; close/update relevant follow-ups; persist every remaining gap (e.g. tamper-evidence limits) with a named location; FUP-14 is unrelated and must not be cited.
- [ ] Run `mise run test && mise run typecheck && mise run build && mise run test-examples && mise run docs-check` and `mise run test-isolated-integration`; regenerate docs.
- [ ] Commit `test+docs: prove and document repo-state artifacts`.

---

## Self-Review

**Spec coverage:** capture module/hardening/caps → Task 1; API/mode/validation/event/artifact/error/raw-descriptor integration → Task 2; gated/docs/threat model/roadmap/follow-ups → Task 3.

**Placeholder scan:** No TBD/TODO.

**Review Focus coverage:** hostile git execution and redirection → Task 1 preconditions/tests; client wrong-repo → Task 2 preflight; unborn/truncate/status-cap/timeout → Task 1; artifact/event/loop/parallel/reserved names/caught errors → Task 2; isolated host capture/docs → Task 3.
