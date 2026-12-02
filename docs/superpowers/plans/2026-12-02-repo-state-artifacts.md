# Repo-State Artifacts (H9) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a workflow step capture its repository state (HEAD, tree, status, diff) as a structured `<step.id>.repo` artifact, opt-in and harness-run.

**Architecture:** A host-side `captureRepoState()` that runs read-only Git with a scrubbed environment and streaming caps; `StepDescriptor.capture` validation; `Foundry.mode`; workflow integration (artifact + `artifact.captured` event + `REPO_STATE_FAILED`); gated isolated coverage and docs.

**Tech Stack:** TypeScript, Node `spawn`, Vitest, Git, mise.

**Spec:** `docs/superpowers/specs/2026-12-02-repo-state-artifacts-design.md`

**Delivery:** Task 1 (capture module), Task 2 (workflow API/integration), Task 3 (gated + docs) as three PRs.

## Global Constraints

- Opt-in per step: `capture?: RepoCapture[] | "all"`; no capture otherwise. No commit creation.
- Artifact name `<step.id>.repo`; `RepoState` fields as spec §4; `status`/`dirty`/`changedFiles` always; `head`/`tree`/`diff` only when requested; unborn repo omits head/tree and diffs the empty tree.
- Read-only Git only: `spawn` (no shell), scrubbed env (no inherited `GIT_*`/`SSH_*`/proxy/credentials), `GIT_CONFIG_GLOBAL/SYSTEM=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_PAGER=cat`, `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0`, `safe.directory=<cwd>`, `core.hooksPath=/dev/null`, `core.fsmonitor=false`, `credential.helper=`, `--no-ext-diff`, `--no-textconv`.
- Caps: diff 1 MiB (stream and truncate, `truncated:true`), status 4 MiB (fail), 5 s per command. Failure → `REPO_STATE_FAILED`.
- `capture` rejected inside `parallel`; loops capture per iteration with the final artifact winning. Client mode rejects capture with `INVALID_DESCRIPTOR`.
- No comments beyond JSDoc; no new deps; every task ends with `mise run test && mise run typecheck`.

## Review Focus

- No host command execution from a hostile worktree (textconv/external diff/hooks/credential helpers) and no inherited Git env influence.
- Capture cannot silently read the wrong repository (client mode) or emit a partial/stale object on failure.
- Unborn repo works; `capture:"all"` doesn't fail on a fresh `git init`.
- Diff truncates instead of failing; status cap fails; timeout fails; binary/rename/untracked handled.
- Artifact/event ordering and tags; loop/parallel rules; no capture by default.
- Errors map to `REPO_STATE_FAILED`; mode check for client.

---

### Task 1: Capture module and safe Git runner

**Files:**
- Create: `src/orchestration/repoState.ts`
- Modify: `src/runtime/errors.ts`, `src/index.ts`
- Test: `test/orchestration/repoState.test.ts`

**Interfaces:**
- `RepoCapture = "head" | "tree" | "status" | "diff"`, `RepoState` as spec §4.
- `captureRepoState(directory: string, capture: RepoCapture[] | "all", options?: { timeoutMs?: number; diffLimitBytes?: number }): Promise<RepoState>`.
- `FoundryErrorCode` gains `REPO_STATE_FAILED`.
- Internal `runGit(args, cwd, options)` using `spawn`, per-command timeout, stream caps, scrubbed env and safe config.

- [ ] Tests (temp dirs, host Git in test setup): non-repo failure; unborn repo with `all` (no head/tree, diff includes staged/untracked-tracked work, empty-tree base); clean commit; modified tracked; staged; untracked listed and not in diff; rename paths; binary diff text; diff truncation flag; status-cap failure; timeout failure; scrubbed `GIT_DIR`/`GIT_WORK_TREE`/`SSH_*` ignored; hostile `.gitattributes` textconv command marker must not run (`--no-textconv`); safe.directory fixture (files owned by another uid if practical, else env assertion).
- [ ] Implement; export types/error; regenerate docs.
- [ ] Commit `feat: add safe repository state capture`.

---

### Task 2: Workflow API, validation and integration

**Files:**
- Modify: `src/runtime/foundry.ts` (`Foundry.mode`), `src/orchestration/workflow.ts`, `src/orchestration/run.ts`, `src/orchestration/events.ts`, `src/runtime/errors.ts` if needed, `src/index.ts`
- Test: `test/runtime/foundry.test.ts`, `test/orchestration/workflow.test.ts`, `test/orchestration/run.test.ts`, `test/orchestration/events.test.ts`

**Interfaces:**
- `Foundry.mode: "embedded" | "client" | "isolated"` (read-only).
- `StepDescriptor.capture?: RepoCapture[] | "all"`.
- `WorkflowEvent` gains `artifact.captured` with the step tags.
- `defineWorkflow` validates `capture` (known, non-empty, unique or `"all"`), rejects it on parallel branches, and rejects a `produces.name` colliding with any `<id>.repo` where capture is enabled.
- `executeStep`: after parsing the step artifact, if capture is set: reject client mode (`INVALID_DESCRIPTOR` before `step.started`), call `captureRepoState`, store `<step.id>.repo`, emit `artifact.captured`, then `step.completed`. Capture failure → `step.failed` `REPO_STATE_FAILED` (no artifact).

- [ ] Tests: `Foundry.mode` for all three; capture artifact in result and downstream `consumes`; event order and loop/parallel tags (capture inside loop, rejected in parallel); no capture → none; invalid capture/collision; client mode rejection before step; capture failure event/code; capture does not alter the step's own artifact/output.
- [ ] Implement; JSDoc/exports; regenerate docs.
- [ ] Commit `feat: add opt-in repo-state artifacts to workflow steps`.

---

### Task 3: Gated isolated test, docs, threat model, roadmap

**Files:**
- Modify: `test/integration/isolated.test.ts`
- Modify: `docs/guide/workflows.md`, `docs/guide/runtime.md` (isolated capture note), `docs/security/threat-model.md`, `docs/roadmap.md`, `docs/isolated-executor-followups.md`

- [ ] Gated: after a scripted write in the isolated workspace, capture `all`; assert `dirty`, changed file, diff contains the change, artifact in `result.artifacts`, and the capture runs on the host (not in the container). Keep existing tests.
- [ ] Docs: `StepDescriptor.capture` (fields, artifact name, event, unborn/truncation/failure semantics, loop/parallel rules, client rejection); note that diffs/status are sensitive and capture is read-only.
- [ ] Threat model: repo-state artifacts may contain secrets; Git runs with textconv/ext-diff/hooks disabled; client mode unsupported.
- [ ] Roadmap: H9 Done with PRs; update/close follow-ups (e.g. FUP-14 if relevant); add any new gaps.
- [ ] Run `mise run test && mise run typecheck && mise run test-examples && mise run docs-check` + gated; regenerate docs.
- [ ] Commit `test+docs: prove and document repo-state artifacts`.

---

## Self-Review

**Spec coverage:** capture module/safety/caps → Task 1; API/mode/validation/event/integration → Task 2; gated/docs/threat model/roadmap → Task 3.

**Placeholder scan:** No TBD/TODO.

**Review Focus coverage:** hostile git execution → Task 1 tests; client wrong-repo → Task 2 mode rejection; unborn/truncate/status-cap/timeout → Task 1; artifact/event/loop/parallel → Task 2; isolated host capture/docs → Task 3.
