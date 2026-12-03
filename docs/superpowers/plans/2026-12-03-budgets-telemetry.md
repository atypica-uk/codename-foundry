# Budgets and Telemetry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add opt-in run/step/workflow budgets that hard-stop with `BUDGET_EXCEEDED`, and a usage record for every run.

**Architecture:** Pure budget composition (`src/runtime/budget.ts`) and a session-usage tracker (`src/runtime/usage.ts`); the runtime reads `sessions.get` at attempt boundaries, tracks live `session.usage.updated`/`session.step.*` events, and interrupts via `session.interrupt`; the workflow composes step/workflow budgets and aggregates usage.

**Tech Stack:** TypeScript, Vitest, OpenCode SDK events, mise.

**Spec:** `docs/superpowers/specs/2026-12-03-budgets-telemetry-design.md`

**Delivery:** five tasks as small PRs (budget types, usage tracker, runtime, workflow, gated+docs).

## Global Constraints

- Opt-in: no budget means no behaviour change. No default caps.
- `Budget = { maxCost?, maxTokens?, maxTurns?, maxDurationMs? }`; USD cost, OpenCode `TokenUsage.total()` tokens (input + output + reasoning + cache read + cache write), model steps for turns, wall-clock ms for duration. At least one field; unknown keys and out-of-range values rejected.
- Composition is `min` per defined dimension; a step cannot widen a workflow budget.
- Hard stop: interrupt the session, keep partial output (last 64 KiB in error details), fail with `BUDGET_EXCEEDED` (kind `environment`, `retryable: false`). No retry after a budget stop.
- A caller abort wins over a budget: the run is aborted, not budget-failed.
- Retries and model fallback share one run budget; a retry does not reset it.
- `sessions.get` is authoritative at attempt start/end; live `session.usage.updated` and summed `session.step.ended`/`session.step.failed`/`session.usage.recorded` are the live/fallback sources. Unreported usage is `reported: false`; cost/token budgets cannot constrain it, turns/duration still do.
- Workflow preflight runs after `when` and before `step.started`; a skipped step never fails on budget.
- Step budgets are per loop invocation; a workflow budget is the total cap.
- Aborted workflows record usage, including the aborting step.
- Descendant/subagent sessions are excluded; isolated denies `task`/`subagent`; documented and followed up.
- Parallel workflow branches get the remaining budget at group start; the group may overshoot by in-flight runs (follow-up).
- No comments beyond JSDoc; no new deps; every task ends with its named checks.

## Review Focus

- `maxTokens` uses the total including cache and reasoning; a cache-heavy run trips at the same number OpenCode reports.
- A reused caller session is charged only the run's delta, not earlier work.
- A budget stop is not retried and preserves the partial output.
- A caller abort is never reported as `BUDGET_EXCEEDED`.
- `reported: false` usage does not falsely pass or falsely trip a cost/token budget.
- A skipped `when` step does not fail when the workflow budget is exhausted; an aborted workflow still aggregates.

---

### Task 1: Budget type, validation, composition and usage shape

**Files:**
- Create: `src/runtime/budget.ts`
- Modify: `src/runtime/events.ts`, `src/runtime/errors.ts`, `src/index.ts`
- Test: `test/runtime/budget.test.ts`

**Interfaces:**
- `Budget` as in Global Constraints.
- `validateBudget(value: unknown): Budget` — throws `FoundryError` `INVALID_DESCRIPTOR`; rejects `{}`, unknown keys, non-finite, `maxCost < 0`, non-positive/non-integer tokens/turns/duration.
- `composeBudgets(...budgets: Array<Budget | undefined>): Budget | undefined` — min per defined dimension; `undefined` when none is defined.
- `remainingBudget(budget: Budget | undefined, used: RunUsage): Budget | undefined` — subtracts used (cost, tokens where `usedTokens = totalTokens ?? input + output + reasoning + cache read/write`, turns, durationMs), clamps at 0; undefined when no dimension.
- `isBudgetExhausted(budget: Budget, used: RunUsage): boolean` — any defined dimension `<= 0` in `remainingBudget`.
- Extend `RunUsage` with `reasoningTokens?`, `cacheReadTokens?`, `cacheWriteTokens?`, `totalTokens?`, `turns?`, `durationMs?`, `model?: ConcreteModel`, `attempts?`, `tools?: Record<string, { started: number; completed: number; failed: number }>`, `reported?: boolean`.
- `RunInput.budget?: Budget` (typed; enforcement is Task 3).
- `run.failed` event gains `usage?: RunUsage`.
- `FoundryErrorCode` gains `BUDGET_EXCEEDED`.
- Export `Budget` and the helpers from `src/index.ts`.

- [ ] **Step 1: Write failing tests** for valid/invalid budgets, min composition, remaining clamping, exhaustion (cost, tokens, turns, duration), and the extended `RunUsage`/`run.failed` type shape.
- [ ] **Step 2: Run** `mise run test -- test/runtime/budget.test.ts`; expect failures.
- [ ] **Step 3: Implement** the module and the type additions.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`; regenerate `docs/api`.
- [ ] **Step 5: Commit** `feat: add budget types and composition`.

---

### Task 2: Session usage tracker

**Files:**
- Create: `src/runtime/usage.ts`
- Test: `test/runtime/usage.test.ts`

**Interfaces:**
- `SessionUsage = { cost: number; tokens: { input; output; reasoning; cache: { read; write } } }`.
- `sessionUsageFromInfo(value: unknown): SessionUsage | undefined` — validates the SDK `SessionInfo` cost/tokens shape.
- `emptyRunUsage(): RunUsage` — zeros, `reported: false`.
- `addRunUsage(total: RunUsage, delta: RunUsage): RunUsage` — sums numeric fields, token fields, turns, attempts, tool counts; `reported` OR; keeps the later `model`; `durationMs` adds (workflow wall-clock is set by the caller).
- `AttemptUsageTracker`:
  - `observe(raw: RawEvent): void` — `session.usage.updated` (latest cumulative), `session.usage.recorded` (add to fallback), `session.step.started` (turn count + `model` mapped from `{ providerID, id }` to `{ providerID, modelID: id }`), `session.step.ended`/`session.step.failed` (add cost/tokens to fallback when present).
  - `recordTool(event: FoundryEvent): void` — counts started/completed/failed by tool name.
  - `snapshot(): RunUsage` — current live usage (latest cumulative minus baseline, or fallback sum), used for budget checks.
  - `reconcile(final: SessionUsage | undefined): RunUsage` — prefers `final - baseline`; else latest cumulative minus baseline; else fallback sum; `reported` true only when one of those produced data.
- `createAttemptUsageTracker(baseline: SessionUsage | undefined): AttemptUsageTracker`.
- `totalTokens` = input + output + reasoning + cache.read + cache.write.

- [ ] **Step 1: Write failing tests**: baseline delta for a reused session; fresh baseline 0; latest cumulative wins; fallback to summed step/recorded events; reconcile prefers final; turns and model; tool counts; `reported` false with no events.
- [ ] **Step 2: Run** `mise run test -- test/runtime/usage.test.ts`; expect failures.
- [ ] **Step 3: Implement** the tracker and helpers.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`.
- [ ] **Step 5: Commit** `feat: add session usage tracking`.

---

### Task 3: Runtime enforcement and usage records

**Files:**
- Modify: `src/runtime/runtime.ts`, `src/runtime/foundry.ts`
- Test: `test/runtime/foundry.test.ts`, `test/runtime/runtime.test.ts` (adapter mapping)
- Modify test fakes: `test/factory-workflow.test.ts`, `test/orchestration/run.test.ts` if the `Host` fake needs the new methods.

**Interfaces:**
- `Host.sessions.get(input: { sessionID: string }): Promise<SessionUsage | undefined>` and `Host.sessions.interrupt(input: { sessionID: string }): Promise<void>`; add the same to `ClientLike`/`EmbeddedLike` and map `SessionInfo.cost`/`tokens` in `adaptClientToHost`/`adaptEmbeddedToHost`.
- A run budget is tracked across attempts:
  - `baseline = await sessions.get({sessionID})` at attempt start (catch → undefined); `createAttemptUsageTracker(baseline)`. If `get` is unavailable, use a zero baseline for a fresh isolated session and leave it undefined for a reused caller session (first observed cumulative, documented).
  - On each raw event: `tracker.observe(raw)`; on translated tool events: `tracker.recordTool(event)`; after each update, if `input.budget` is defined and `isBudgetExhausted(input.budget, addRunUsage(runUsage, tracker.snapshot()))`, set `budgetExceeded = true` and call `sessions.interrupt({sessionID})` once.
  - A `setTimeout` for `maxDurationMs` (remaining from run start) does the same.
  - At attempt end: `final = await sessions.get(...)`; `attemptUsage = tracker.reconcile(final)`; `runUsage = addRunUsage(runUsage, attemptUsage)`.
  - Budget stop: `state.status = "failed"`; `state.error = new FoundryError({ code: "BUDGET_EXCEEDED", message: "Run budget exceeded", kind: "environment", retryable: false, details: { output: state.output.slice(-65536), usage } })`; do not retry.
  - Caller abort wins: if `input.signal?.aborted`, the result is aborted with `usage`, not `BUDGET_EXCEEDED`.
- `RunResult.usage` on completed and aborted; `run.failed` carries `usage` for every failure. `attempts` and `durationMs` (run wall-clock) are filled.
- Retries: a failed retryable attempt adds its usage and preserves the run budget; an exhausted budget prevents a retry.

- [ ] **Step 1: Write failing tests**: budget exceeded on tokens/turns/cost/duration interrupts and fails `BUDGET_EXCEEDED` with partial output and usage; no retry; cumulative across a retry; abort wins; unreported usage (`reported:false`) does not trip cost/tokens but turns/duration still do; success/abort/failure usage; `sessions.get` baseline for a reused session; adapter mapping; interrupt called once.
- [ ] **Step 2: Run** `mise run test -- test/runtime/foundry.test.ts test/runtime/runtime.test.ts`; expect failures.
- [ ] **Step 3: Implement** the adapters and runtime tracking.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`.
- [ ] **Step 5: Commit** `feat: enforce run budgets and record usage`.

---

### Task 4: Workflow budgets and aggregates

**Files:**
- Modify: `src/orchestration/workflow.ts`, `src/orchestration/run.ts`, `src/orchestration/events.ts`
- Test: `test/orchestration/workflow.test.ts`, `test/orchestration/run.test.ts`, `test/orchestration/events.test.ts`

**Interfaces:**
- `StepDescriptor.budget?: Budget` (static; validate in `defineWorkflow`).
- `WorkflowInput.budget?: Budget`; validate at `runWorkflow`/`streamWorkflow` entry.
- `WorkflowResult.usage?: RunUsage`.
- `executeStep`: after `when`, compute `remaining = remainingBudget(input.budget, workflowUsage)`; if `remaining` is exhausted → `step.failed` `BUDGET_EXCEEDED` before `step.started`. `effective = composeBudgets(step.budget, remaining)`; pass `budget: effective` to `foundry.stream`.
- `streamWorkflow` creates a shared mutable `WorkflowUsage { usage: RunUsage }` and passes it to `executeStep`/`runBranch`. Collect usage from `run.completed.result.usage` and `run.failed.usage`; add to the shared aggregate even on failure/abort. `StepResult` gains `usage?: RunUsage`; `abortedResult(workflowID, artifacts, loops, usage)` carries it.
- `WorkflowResult.usage` sums all steps (completed, failed, aborted, skipped adds nothing); `abortedResult` includes it; a failed workflow puts the aggregate in the error `details.usage`.
- Loop: recompute `remaining` each iteration; step budget per invocation.
- Parallel: compute the remaining at group start and pass it to each branch; aggregate after. Document the overshoot.

- [ ] **Step 1: Write failing tests**: step budget composition; workflow preflight before `step.started`; `when:false` skips and does not fail; aggregate on completion; aborted result usage; loop per-invocation budget; parallel group budget; failure usage.
- [ ] **Step 2: Run** `mise run test -- test/orchestration/workflow.test.ts test/orchestration/run.test.ts`; expect failures.
- [ ] **Step 3: Implement** the workflow budget plumbing.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`; regenerate docs.
- [ ] **Step 5: Commit** `feat: add workflow budgets and usage aggregates`.

---

### Task 5: Gated test, guides, threat model, roadmap

**Files:**
- Modify: `test/integration/isolated.test.ts` (or the capabilities gated block), `test/integration/isolated-capabilities-stub-provider.mjs` if a new mode is needed
- Modify: `docs/guide/runtime.md`, `docs/guide/workflows.md`, `docs/security/threat-model.md`, `SECURITY.md` if needed, `docs/roadmap.md`, `docs/isolated-executor-followups.md`

- [ ] Gated: run the capabilities stub with `budget: { maxTurns: 1 }` (it needs a tool call plus a final step); assert `BUDGET_EXCEEDED`, `run.failed.usage`/`step.failed` usage, partial output, and normal teardown. Add a generous-budget success case that records `usage.reported` and non-zero turns.
- [ ] Docs: `Budget` shape and units, composition, hard-stop/partial output, retries, unreported usage, workflow/step/loop semantics, preflight-after-`when`, aborted aggregates, and that budgets are guardrails not security boundaries.
- [ ] Threat model/SECURITY: budgets bound model spend and wall-clock but are soft (in-flight step, provider under-reporting, subagent sessions in embedded/client); no new host boundary.
- [ ] Roadmap: H10 Done; add follow-ups for a strict shared parallel tracker, descendant-session accounting, and resume (H12/FUP-n), with named locations.
- [ ] Run `mise run test && mise run typecheck && mise run typecheck-isolated && mise run build && mise run test-examples && mise run docs-check` and `mise run test-isolated-integration`; regenerate docs.
- [ ] Commit `test+docs: prove and document budgets and telemetry`.

---

## Self-Review

**Spec coverage:** budget types/validation/composition → Task 1; usage tracker → Task 2; adapters/runtime enforcement/usage → Task 3; workflow budgets/aggregates → Task 4; gated/docs/threat model/roadmap → Task 5.

**Placeholder scan:** No TBD/TODO.

**Review Focus coverage:** total tokens/cache → Task 2 tests; reused-session delta → Task 2/3; no retry/partial output → Task 3; abort wins → Task 3; unreported usage → Task 2/3; skipped `when`/aborted aggregate → Task 4.
