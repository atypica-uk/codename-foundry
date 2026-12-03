# Budgets and Telemetry — Design

**Date:** 2026-12-03
**Status:** Proposed
**Roadmap item:** H10
**Source:** issue #28 lessons 6 and 7

---

## 1. Intent

Foundry can run an agent until it stops on its own. There is no ceiling on
tokens, cost, turns or wall-clock, and no record of what a run actually used.
That is fine for a local experiment and wrong for production: one loop or one
large repository can spend an unbounded amount, and when a run goes wrong there
is nothing to inspect but streamed text.

This design adds opt-in budgets to runs, steps and workflows, and a usage
record for every run. When a budget is hit the run stops hard, keeps what it has
produced so far, and fails with `BUDGET_EXCEEDED`. A workflow refuses the next
step once its remaining budget is gone.

## 2. Goals

- `Budget` with optional `maxCost` (USD), `maxTokens`, `maxTurns` and
  `maxDurationMs`, enforced against provider-reported usage.
- Budgets on `RunInput`, `StepDescriptor` and `WorkflowInput`; step and
  workflow budgets compose narrow-only (the minimum per dimension).
- A hard stop: interrupt the in-flight session, keep the partial output and
  workspace changes, and fail with `BUDGET_EXCEEDED`.
- A run usage record on success, abort and failure, and an aggregate on the
  workflow result.
- The record carries tokens (input, output, reasoning, cache read/write,
  total), cost, turns, duration, the model that answered, attempts and tool
  counts.
- No behaviour change without a budget: existing runs stay unbounded.

## 3. Non-Goals

- Resuming an interrupted run. The session and workspace survive where the mode
  supports them, but resuming is a separate feature.
- Estimating a prompt's token size before starting. A run can start and exceed
  immediately; the ceiling is enforced as usage is reported.
- Default caps or presets. H4 owns safe defaults.
- Enforcing budgets in the model proxy. OpenAI-compatible usage is good enough;
  the proxy sees provider responses but would duplicate this logic and only
  work in isolated mode.
- A strict shared budget across concurrent parallel branches. Phase 1 passes
  each branch the remaining budget at group start; the group can overshoot by
  the runs already in flight. A shared tracker is a follow-up.
- Provider pricing tables, currency conversion, or correcting provider-reported
  cost.
- Counting non-model work (shell, file I/O) against token or cost budgets;
  `maxDurationMs` is the wall-clock guard.
- Counting descendant (subagent) sessions in embedded/client. Isolated mode
  denies the `task`/`subagent` tools, so the production path has no descendants;
  embedded/client budgets cover the primary session only. This is persisted as
  a follow-up.

## 4. Approaches

1. **Runtime budgets + workflow aggregate (chosen).** The runtime watches
   usage events and interrupts the session; the workflow passes the narrowest
   remaining budget and sums step usage. Strict per run and per step; workflow
   budgets are exact sequentially and best-effort across parallel branches.
2. **Workflow accounting only.** Check usage after each step and refuse the
   next. Simpler, but a single runaway turn is unbounded, which defeats the
   production purpose.
3. **Proxy-level budgets.** Enforce from provider responses in the isolated
   model proxy. Precise for isolated mode, unavailable in embedded/client, no
   turn notion, and duplicates OpenCode's own accounting.

## 5. Shape

```ts
interface Budget {
  maxCost?: number;        // USD, finite, >= 0
  maxTokens?: number;      // total tokens, integer > 0
  maxTurns?: number;       // model steps, integer > 0
  maxDurationMs?: number;  // wall-clock from run start, integer > 0
}

interface RunUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
  cost: number;
  turns?: number;
  durationMs?: number;
  model?: ConcreteModel;
  attempts?: number;
  tools?: Record<string, { started: number; completed: number; failed: number }>;
  reported?: boolean;
}
```

- `Budget` must contain at least one field; unknown keys and non-finite or
  out-of-range values are rejected. `{}` is invalid.
- `RunInput.budget?: Budget`; `StepDescriptor.budget?: Budget` (static, not a
  resolver); `WorkflowInput.budget?: Budget`.
- `RunResult.usage?: RunUsage` on completed and aborted runs.
- `run.failed` event gains `usage?: RunUsage` so a failed run still records
  what it used.
- `WorkflowResult.usage?: RunUsage` aggregates completed, failed and skipped
  steps (numeric fields summed; `durationMs` is workflow wall-clock and
  `model` is omitted).
- `FoundryErrorCode` gains `BUDGET_EXCEEDED` (kind `environment`,
  `retryable: false`).

## 6. Enforcement

### Per run

A run budget applies to the whole run, across model fallback and retries. A
retry does not reset it.

The session is the accounting boundary. `sessions.get` (added to the host
adapters) returns the session's cumulative `cost` and `tokens`; it is the
authoritative source at attempt boundaries.

The runtime tracks, in the attempt loop:

- **Baseline:** read `sessions.get` at attempt start. A fresh session starts at
  zero, so its first reported total is the first step's usage. For a reused
  caller session, the baseline excludes work before this run. If the adapter
  has no `sessions.get`, use zero for an isolated fresh session and the first
  observed cumulative value for a reused one (documented approximation).
- **Cost and tokens, live:** `session.usage.updated` is the cumulative session
  total; the run's current value is the latest total minus the baseline. If
  those events do not arrive, sum the attempt's `session.step.ended` and
  `session.step.failed` cost/tokens instead.
- **Reconcile at attempt end:** read `sessions.get` again and use its delta as
  the attempt's final usage. If one source is unavailable, fall back to the
  other. If neither is available, record zero with `reported: false`.
- **Turns** by counting `session.step.started` (one provider request each).
- **Duration** from the run's first attempt start, including retry backoff.
- **Tool activity** from the translated `tool.started` / `tool.completed` /
  `tool.failed` events.

On every update, and on a duration timer, the runtime compares the run totals
with the budget. When a dimension is exceeded it sets a budget flag, calls
`session.interrupt({ sessionID })`, and stops the attempt. The attempt is
failed — not aborted — with `BUDGET_EXCEEDED`, `details` carrying the partial
`output` (bounded to 64 KiB) and the usage record. A caller abort still wins:
if `input.signal` is aborted, the run is aborted, not budget-failed.

The interrupt is best-effort. A provider request already in flight may finish;
the ceiling is checked when the next usage event arrives. If the interrupt
fails or the provider ignores it, the runtime stops reading, fails the run, and
in isolated mode the container teardown stops the agent. This is documented as
a soft ceiling, not a hard process limit.

### Per step and workflow

- `effectiveBudget = min(step.budget, workflowRemaining)` per dimension.
  A missing side does not constrain; a step cannot widen the workflow budget.
- `when` is evaluated first; a skipped step consumes nothing and never fails
  on budget. After `when` says run and before `step.started`, if any defined
  dimension of the workflow remainder is `<= 0`, the workflow fails with
  `BUDGET_EXCEEDED`.
- After every step, its usage (including a failed or aborted run's usage) is
  added to the workflow total. Loops recompute the remainder each iteration.
- A step budget applies per invocation: a loop iteration gets the step budget
  again. Loops therefore multiply a step budget; use a workflow budget for a
  total cap.
- The workflow result carries the aggregate, including completed steps and the
  step that was aborted. The aborted result carries it too. A failed workflow
  exposes the aggregate in the error details.
- In a parallel group, each branch receives the remaining budget at group
  start; the aggregate is summed after the group. The group can overshoot by
  the in-flight runs. This is documented and tracked as a follow-up.

## 7. Usage Record

- `maxTokens` and `RunUsage.totalTokens` use OpenCode's `TokenUsage.total()`:
  input + output + reasoning + cache read + cache write. Cache reads can
  dominate a multi-turn run; this is the same number OpenCode reports.
- `reported` is true when any runtime usage or step-ended event was seen.
  Unreported usage records zero tokens/cost with `reported: false`; cost and
  token budgets cannot constrain a provider that reports nothing. Turns and
  duration still work.
- `turns` counts model steps; `attempts` counts run attempts including failed
  and retried ones. Descendant sessions are not counted (see §3 and §9).
- `model` is the last model that produced a step.
- `tools` counts started/completed/failed per tool name.
- `durationMs` is wall-clock for the run; the workflow aggregate uses workflow
  wall-clock.
- Usage is recorded for completed, aborted and failed runs. A failed run's
  usage is on `run.failed.usage`; a step failure copies it into the workflow
  aggregate before `step.failed`.

## 8. Mode Support

- **Embedded, client and isolated:** all consume the same event stream, so
  usage and turns are available in every mode. `session.interrupt` and
  `session.get` are added to the `Host`/`ClientLike`/`EmbeddedLike` adapters; if
  a host lacks interrupt, budget enforcement fails the run at the first
  exceedance but cannot stop the agent (documented; all three bundled adapters
  have it). If it lacks `get`, the baseline falls back as described in §6.
- Isolated mode keeps a fresh session per attempt, so deltas are whole-session.
- Embedded/client may reuse a caller session; only the run's delta counts.

## 9. Security and Limits

- A budget is an operational guardrail, not a security boundary. A custom or
  compromised provider can under-report usage; a malicious agent can do work
  outside model calls. `maxDurationMs` bounds wall-clock.
- A single provider step can overshoot before the next event; only a proxy or
  process limit is exact.
- Partial output and workspace changes remain after a budget stop. The error
  carries the last 64 KiB of text.
- Usage may contain provider/model identifiers; it is not secret-bearing like a
  diff, but it is recorded in events and results.
- Embedded/client can delegate to subagent sessions via `task`/`subagent`;
  those sessions are outside the primary session's budget. Isolated mode denies
  those tools. The gap is documented and tracked as a follow-up.

## 10. Testing

- Validation and composition: every dimension, empty/unknown/invalid, min
  composition, step cannot widen workflow, zero remaining refuses.
- Usage extraction from fake events: cumulative deltas, reused session
  baseline, fallback to step-ended, turns, model, tools, unreported usage,
  format conversion.
- Runtime: budget exceeded interrupts and fails with `BUDGET_EXCEEDED`; partial
  output; no retry; cumulative across a retry; caller abort wins; duration
  timer; interrupt failure; usage on success/abort/failure.
- Workflow: effective budget, preflight before `step.started`, aggregate,
  loops, skipped steps, parallel overshoot, failure usage.
- Gated isolated: a `maxTurns: 1` run against the stub provider (which needs a
  second step for a tool call) fails `BUDGET_EXCEEDED`, records usage, and
  tears down cleanly.
- Docs, threat model, roadmap.

## 11. Phasing

1. `Budget` types, validation, composition and pure usage extraction helpers;
   `BUDGET_EXCEEDED`.
2. `session.interrupt` and `session.get` adapters; runtime usage tracking
   (baseline, live, reconcile) across attempts; `RunInput.budget`,
   `RunResult.usage`, `run.failed.usage`; tests.
3. `StepDescriptor.budget`, `WorkflowInput.budget`, effective budget,
   preflight, aggregate, `WorkflowResult.usage`; tests.
4. Gated isolated test, guides, threat model, roadmap, follow-ups.

## 12. Decisions

- Opt-in; no default caps.
- Hard stop on exceedance, partial output preserved.
- Cost/tokens/turns/duration; no non-model work.
- Per-run limits strict; workflow budgets exact sequentially, best-effort in
  parallel.
- Unreported usage cannot be constrained for cost/tokens; it is recorded
  honestly.
- Retries and fallback share one run budget.
- `sessions.get` is the authoritative usage source at attempt boundaries;
  event totals are the live/fallback source.
- Aborted workflows record usage, including the aborting step.
- Step budgets apply per loop invocation; a workflow budget is the total cap.
- The workflow budget preflight runs after `when`, so a skipped step never
  fails on budget.
- Descendant sessions are excluded in embedded/client and denied in isolated;
  tracked as a follow-up.
