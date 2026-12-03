# Budgets and Telemetry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add opt-in run/step/workflow budgets that hard-stop with `BUDGET_EXCEEDED`, and a usage record for every run.

**Architecture:** Pure budget composition (`src/runtime/budget.ts`) and a session-usage tracker (`src/runtime/usage.ts`); the runtime reads optional `sessions.get` at attempt boundaries, tracks live `session.usage.updated`/`session.step.*`/tool events, and interrupts via optional `sessions.interrupt`; the workflow composes step/workflow budgets and sums step usage through one path.

**Tech Stack:** TypeScript, Vitest, OpenCode SDK events, mise.

**Spec:** `docs/superpowers/specs/2026-12-03-budgets-telemetry-design.md`

**Delivery:** five tasks as small PRs (budget types, usage tracker, runtime, workflow, gated+docs).

## Global Constraints

- Enforcement is opt-in; usage recording is always on. No default caps.
- `Budget = { maxCost?, maxTokens?, maxTurns?, maxDurationMs? }`; USD cost (`>= 0`), tokens (`> 0` integer, OpenCode total formula), model steps (`> 0`), wall-clock ms (`> 0`). At least one field; unknown keys and out-of-range values rejected. `{}` invalid.
- Composition is `min` per defined dimension; a step cannot widen a workflow budget.
- Hard stop: store the tripping snapshot, call `interrupt` (swallow rejection), leave the loop immediately with `failure = BUDGET_EXCEEDED`, keep partial output (last 64 KiB UTF-16 units in details), no retry. A caller abort wins.
- `withAttemptDetails` merges the original details instead of replacing them.
- Retries and model fallback share one run budget; `attempts` is run-scoped.
- `sessions.get` is authoritative when available; live cumulative/step/recorded values are monotonic sources; `reported` means a source delivered values (zero counts), not that enforcement succeeded.
- Observe events only after the runtime's session filter. Tool counts use raw tool events deduplicated by call id.
- Workflow preflight runs after `when`, immediately before `step.started`, after the existing capability/agent/unknown-agent checks.
- Step budgets are per loop invocation; a workflow budget is the total cap. Parallel branches get the remainder at group start; the group may overshoot.
- One accounting path: `executeStep` returns usage; `streamWorkflow` sums results. No shared mutable aggregate.
- `durationMs` is wall-clock at run/workflow level only; `addRunUsage` ignores it.
- Aborted workflows record usage, including the aborting step. A failed workflow wraps the error with `details.usage`.
- Descendant/subagent sessions are excluded; isolated denies `task`/`subagent`; documented and followed up.
- No comments beyond JSDoc; no new deps; every task ends with its named checks.

## Review Focus

- A budget stop is `BUDGET_EXCEEDED`, never `aborted` or `completed`; the tripping usage and partial output survive `withAttemptDetails`.
- A reused caller session is charged only the run's delta; a missing baseline is a state machine, never `NaN`.
- An interrupt rejection cannot become a retryable `RUN_FAILED`, and a duration trip wakes the loop immediately.
- `reported: false` usage is recorded honestly; cost/token budgets do not pretend to enforce it, turns/duration still do.
- A skipped `when` step does not fail when the workflow budget is exhausted; the aggregate is counted once and survives failure/abort.
- Tool counts are not doubled by content-update events; turns and total tokens match a two-step fake run.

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
- `exceededDimension(budget: Budget, used: RunUsage): keyof Budget | undefined` — the first dimension at or over its limit.
- `remainingBudget(budget: Budget | undefined, used: RunUsage): Budget | undefined` — subtracts used (cost, tokens where `usedTokens = totalTokens ?? input + output + reasoning + cache read/write`, turns, durationMs), clamps at 0; undefined when no dimension.
- `isBudgetExhausted(budget: Budget, used: RunUsage): boolean` — `exceededDimension` is defined.
- Extend `RunUsage` with `reasoningTokens?`, `cacheReadTokens?`, `cacheWriteTokens?`, `totalTokens?`, `turns?`, `durationMs?`, `model?: ConcreteModel`, `attempts?`, `tools?: Record<string, { started: number; completed: number; failed: number }>`, `reported?: boolean`.
- `RunInput.budget?: Budget` (typed; validation in Task 3/4).
- `run.failed` gains optional `usage?: RunUsage` (Task 3 always sets it; optional keeps existing literals compiling).
- `FoundryErrorCode` gains `BUDGET_EXCEEDED`.
- Export `Budget` and helpers from `src/index.ts`.

- [ ] **Step 1: Write failing tests** for valid/invalid budgets (`{}`, unknown keys, `maxCost: 0` tripping at zero use, zero/negative tokens/turns/duration), min composition, remaining clamping, and exhaustion per dimension.
- [ ] **Step 2: Run** `mise run test -- test/runtime/budget.test.ts`; expect failures.
- [ ] **Step 3: Implement** the module and type additions.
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
- `addRunUsage(total: RunUsage, delta: RunUsage): RunUsage` — sums numeric/token/turn/attempt fields and tool counts, ORs `reported`, keeps the later `model`; **ignores `durationMs`**.
- `usageToJson(usage: RunUsage): Json` — plain JSON object for `FoundryError.details`.
- `AttemptUsageTracker`:
  - `observe(raw: RawEvent): void` — only after the session filter. Handles `session.usage.updated` (latest cumulative), `session.usage.recorded` (fallback sum), `session.step.started` (turn + model mapped to `{ providerID, modelID: id }`), `session.step.ended`/`session.step.failed` (fallback sum when cost/tokens exist), and raw `session.tool.input.started`/`session.tool.success`/`session.tool.failed` (count per call id, dedupe).
  - `snapshot(): RunUsage` — monotonic maximum of the live sources; zero before any baseline/value.
  - `reconcile(final: SessionUsage | undefined): RunUsage` — max of `final - baseline`, the live snapshot, and the fallback sum; `reported` true when any source delivered values.
- `createAttemptUsageTracker(baseline: SessionUsage | undefined)` — if `baseline` is undefined, the first cumulative value becomes the baseline (state machine), so the initial delta is zero; never `NaN`.
- `totalTokens` = input + output + reasoning + cache.read + cache.write; missing optional fields default to 0.

- [ ] **Step 1: Write failing tests**: explicit zero baseline; undefined-baseline state machine; reused-session delta; latest cumulative; fallback to step/recorded; monotonic max (a lower final cannot regress); turns/model mapping; tool dedupe across raw events; `reported` true for zero values, false with no source; `totalTokens` across two steps; `usageToJson`.
- [ ] **Step 2: Run** `mise run test -- test/runtime/usage.test.ts`; expect failures.
- [ ] **Step 3: Implement** the tracker and helpers.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`.
- [ ] **Step 5: Commit** `feat: add session usage tracking`.

---

### Task 3: Runtime enforcement and usage records

**Files:**
- Modify: `src/runtime/runtime.ts`, `src/runtime/foundry.ts`
- Test: `test/runtime/foundry.test.ts`, `test/runtime/runtime.test.ts`, `test/runtime/isolated/wiring.test.ts` (fakes)

**Interfaces:**
- `Host.sessions.get?(input: { sessionID: string }): Promise<SessionUsage | undefined>` and `Host.sessions.interrupt?(input: { sessionID: string }): Promise<void>`.
- `ClientLike.session.get(input): Promise<SessionInfo>` and `interrupt(input): Promise<unknown>` (raw return types, so the compatibility assertion holds); `EmbeddedLike.sessions.get?`/`interrupt?` returning `unknown`. `adaptClientToHost`/`adaptEmbeddedToHost` map `SessionInfo.cost`/`tokens` to `SessionUsage` and normalise interrupt to `void`.
- `stream()`:
  - Validate `input.budget` before `run.started`; invalid → `run.failed` `INVALID_DESCRIPTOR` with `usage: emptyRunUsage()`.
  - `runStartedAt = Date.now()`; `runUsage = emptyRunUsage()`; `runAttempts = 0` (outside the model loop).
  - Per attempt: `runAttempts += 1`; baseline from `sessions.get` when present, else a zero baseline in isolated and `undefined` (state machine) for a reused caller session; `createAttemptUsageTracker(baseline)`.
  - A `RunBudgetState { limit, prior: RunUsage, tripped, tripUsage?, interrupt() }` is created per attempt. `runAttempt` observes raw events after the session filter, checks `isBudgetExhausted(limit, addRunUsage(prior, tracker.snapshot()))` after every update, and on a trip stores `tripUsage`, calls `interrupt` once (`.catch(() => {})`), sets `tripped`, and breaks. A duration timer races the existing loop and does the same.
  - On trip: `failure = budgetError(...)`; `outcome = "failed"`; ignore `session.execution.interrupted`/`succeeded`; caller abort overrides to aborted. The attempt is not retried.
  - At attempt end: `final = await sessions.get?.(...)`; `runUsage = addRunUsage(runUsage, tracker.reconcile(final))`.
- `budgetError(budget, used, output)` → `FoundryError` `BUDGET_EXCEEDED`, kind `environment`, `retryable: false`, `details: { dimension, limit, usage: usageToJson(used), output: output.slice(-65536) }`.
- `withAttemptDetails` merges `error.details` with `{ attempts, models }`.
- Attach `usage` to every terminal event: pre-attempt `run.failed` (empty usage), setup/abort `run.completed`, repo-capture abort, retry-sleep abort, model-unavailable/failure yields, success and budget failures. Set `attempts` and `durationMs` (run wall-clock) once at the terminal point.
- `RunResult.usage` is optional in the type but always set on completed/aborted; `run.failed.usage` is optional in the type but always set on every failure.
- Clear the duration timer in `finally`.

- [ ] **Step 1: Write failing tests**: token/turn/cost/duration trips fail `BUDGET_EXCEEDED` with the tripping snapshot, partial output, `reported`, and no `run.completed`; a later `succeeded`/`interrupted` does not change the outcome; `withAttemptDetails` preserves details; interrupt rejection swallowed; duration trip wakes promptly; no retry (trip with no progress); cumulative across retry/fallback; caller abort wins; usage on every early-exit path; `get` mapping; missing `get` state machine; totalTokens/turns from a two-step fake.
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
- `WorkflowInput.budget?: Budget`; validate at `streamWorkflow` entry (throw `INVALID_DESCRIPTOR` before `workflow.started`).
- `WorkflowResult.usage?: RunUsage`; always populated by `streamWorkflow` (zeros/`reported:false` when nothing ran), optional so existing result literals keep compiling.
- `executeStep(..., context: { parallelID?: string; used: RunUsage; workflowStart: number })` returns `StepResult` with `usage?: RunUsage`.
- Preflight: after `when`, after capability/agent/unknown-agent checks, before `step.started`. `remaining = remainingBudget(input.budget, used)`; if `remaining` exists and `exhaustedDimension`/`isBudgetExhausted` is true → `step.failed` `BUDGET_EXCEEDED` before `step.started`. Effective run budget = `composeBudgets(step.budget, remaining)`.
- Collect `result.usage` / `run.failed.usage` into the returned `StepResult.usage`.
- `streamWorkflow` maintains `workflowUsage` and adds each `stepResult.usage` exactly once (completed, failed, aborted; skipped adds nothing). For loops, recompute `remaining` each iteration. For parallel, compute the remainder once at group start, pass the same `used` to each branch, and sum the branch results after.
- `durationMs` for the workflow aggregate = `Date.now() - workflowStart`; `model` omitted; `reported` OR.
- `abortedResult(workflowID, artifacts, loops, usage)` carries the aggregate. A failed workflow wraps the error at `workflow.failed` with `details: { ...previous, usage: usageToJson(workflowUsage) }`. `step.failed` errors include the run usage in `details` via `usageToJson` when present.
- Remove any double-counting: do not also add usage inside `executeStep`.

- [ ] **Step 1: Write failing tests**: step budget composition; preflight before `step.started`; existing `INVALID_DESCRIPTOR` precedence; `when:false` skips and does not fail; completion aggregate; aborted aggregate including the aborting step; failed-error details; loop per-invocation budget; parallel remainder/group sum; skipped/no-step zeros; no double counting.
- [ ] **Step 2: Run** `mise run test -- test/orchestration/workflow.test.ts test/orchestration/run.test.ts`; expect failures.
- [ ] **Step 3: Implement** the workflow plumbing.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`; regenerate docs.
- [ ] **Step 5: Commit** `feat: add workflow budgets and usage aggregates`.

---

### Task 5: Gated test, guides, threat model, roadmap

**Files:**
- Modify: `test/integration/isolated.test.ts`, `test/integration/isolated-capabilities-stub-provider.mjs` if a mode is needed
- Modify: `docs/guide/runtime.md`, `docs/guide/workflows.md`, `docs/guide/control-flow.md`, `docs/security/threat-model.md`, `SECURITY.md` if needed, `docs/roadmap.md`, `docs/isolated-executor-followups.md`

- [ ] Gated: add a final `usage` chunk (`prompt_tokens: 1`, `completion_tokens: 1`) to the stub's streaming chat text and tool-call responses, and keep the non-streaming and Responses usage. Then run the capabilities stub with `budget: { maxTurns: 2 }` (at-or-over semantics mean `1` trips on the first turn, so `2` exercises the interrupted second turn) and a second case with `maxTokens: 1`; assert `BUDGET_EXCEEDED`, the run/error usage, and normal teardown. A generous two-step run asserts `usage.reported`, `turns >= 2` and `totalTokens >= 4`, which checks the accounting path rather than mere presence. Partial output is covered by the Task 3 unit test (the stub emits no text before the tool call). Note the parent-session/child-session assumption explicitly in the docs.
- [ ] Docs: `Budget` shape/units, composition, hard stop and partial output, no retry, caller abort, unreported usage, per-run/step/loop/workflow semantics, after-`when` preflight, aborted/failed aggregates, and that budgets are guardrails not security boundaries.
- [ ] Threat model/SECURITY: budgets bound model spend and wall-clock but are soft (in-flight step, provider under-reporting, ignored interrupt, subagent sessions in embedded/client); interrupt is the only stop and there is no per-run container teardown; no new host boundary.
- [ ] Roadmap: H10 Done; H4 dependency updated; add `Later` rows for a strict shared parallel tracker and descendant-session accounting (resume is already F5); do not invent H12. FUP-n only for isolated-specific gaps.
- [ ] Run `mise run test && mise run typecheck && mise run typecheck-isolated && mise run build && mise run test-examples && mise run docs-check` and `mise run test-isolated-integration`; regenerate docs.
- [ ] Commit `test+docs: prove and document budgets and telemetry`.

---

## Self-Review

**Spec coverage:** budget types/validation/composition → Task 1; usage tracker → Task 2; adapters/runtime enforcement/usage/details → Task 3; workflow budgets/aggregates → Task 4; gated/docs/threat model/roadmap → Task 5.

**Placeholder scan:** No TBD/TODO.

**Review Focus coverage:** terminal budget failure/details → Task 3; delta/NaN → Task 2/3; interrupt/duration → Task 3; unreported usage → Task 2/3; skipped/aborted/aggregate → Task 4; tool dedupe/two-step totals → Task 2/3.
