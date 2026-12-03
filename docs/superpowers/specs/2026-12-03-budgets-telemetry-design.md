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
- A usage record on every run (completed, aborted, failed) and an aggregate on
  every workflow result.
- The record carries tokens (input, output, reasoning, cache read/write,
  total), cost, turns, duration, the model that answered, attempts and tool
  counts.
- Enforcement is opt-in. Recording is always on: ordinary runs get a usage
  record without declaring a budget.

## 3. Non-Goals

- Resuming an interrupted run. The session and workspace survive where the mode
  supports them, but resuming is a separate feature (F5).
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
  embedded/client budgets cover the primary session only. This is a tracked
  follow-up.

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
  maxDurationMs?: number;  // wall-clock, integer > 0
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

- `Budget` must contain at least one field; unknown keys, non-finite values and
  out-of-range values are rejected. `maxCost` may be `0` ("no spend"; a zero
  limit trips at zero recorded use); tokens, turns and duration must be
  positive. `{}` is invalid.
- `RunInput.budget?: Budget`; `StepDescriptor.budget?: Budget` (static, not a
  resolver); `WorkflowInput.budget?: Budget`.
- `RunResult.usage?: RunUsage` and `run.failed.usage?: RunUsage`; the runtime
  always populates them. They stay optional in the public types so existing
  literals and callers keep compiling.
- `WorkflowResult.usage?: RunUsage`; the workflow always populates it (zeros
  with `reported: false` when nothing ran), optional for the same reason.
- `FoundryErrorCode` gains `BUDGET_EXCEEDED` (kind `environment`,
  `retryable: false`).

## 6. Enforcement

### Per run

A run budget applies to the whole run, across model fallback and retries. A
retry does not reset it. The run clock starts when `stream()` is called,
including host preparation and retry backoff.

The session is the accounting boundary. `sessions.get` (optional on the host
adapters) returns the session's cumulative `cost` and `tokens`; it is
authoritative at attempt boundaries when available.

- **Baseline:** read `sessions.get` at attempt start. A fresh isolated session
  uses an explicit zero baseline. If `get` is unavailable, a reused caller
  session uses a baseline state machine: zero until the first cumulative value
  arrives, then that value becomes the baseline. This avoids `NaN` and
  overcharging earlier work.
- **Live:** `session.usage.updated` is the cumulative session total; the
  current value is the latest total minus the baseline. If those events never
  arrive, sum `session.step.ended`, `session.step.failed` and
  `session.usage.recorded` cost/tokens. The tracker takes the monotonic
  maximum of the sources: a later source can never reduce usage.
- **Reconcile at attempt end:** read `sessions.get` again; the attempt usage is
  the maximum of the final delta and the live value. If neither is available,
  record zeros with `reported: false`.
- **Turns** by counting `session.step.started` (one provider request each).
- **Tools** from raw `session.tool.input.started` / `session.tool.success` /
  `session.tool.failed`, deduplicated by tool-call id. Tool parts inside
  `session.message.content.updated` are not counted again.
- **Duration** at the run level only, from the `stream()` start. Per-attempt
  usage carries none; the terminal `RunResult` sets it once.
- Observe raw events only after the runtime's session filter, so other sessions
  and subagent sessions are not counted.

When a dimension is exceeded, the runtime stores the exact snapshot that
tripped, calls `sessions.interrupt({ sessionID })` (swallowing its rejection),
and leaves the attempt loop immediately with `failure = BUDGET_EXCEEDED` and
`outcome = "failed"`. It does not wait for `session.execution.interrupted`, and
a later `succeeded` event cannot turn a budget stop into a success. A caller
abort still wins: if `input.signal` is aborted, the run is aborted, not
budget-failed.

`withAttemptDetails` preserves the original `details` (attempts and models are
merged, not substituted), so the partial output and usage survive to
`run.failed`, `foundry.run()` callers and workflow errors. The error details
carry the dimension, limit, the tripping usage and the last 64 KiB (UTF-16 code
units) of output.

The interrupt is the only stop. A provider request already in flight may
finish; the ceiling is checked when the next event arrives. If `interrupt` is
unavailable or ignored, the run still fails but the agent may keep running
until `Foundry.close()` tears down the executor. There is no per-run container
teardown.

### Per step and workflow

- The workflow preflight runs after `when` (a skipped step is skipped) and
  immediately before `step.started`, after the existing capability, agent and
  unknown-agent checks, so `INVALID_DESCRIPTOR` keeps precedence.
- `effectiveBudget = min(step.budget, workflowRemaining)` per dimension. A
  step cannot widen the workflow budget. If any defined remaining dimension is
  `<= 0`, the workflow fails with `BUDGET_EXCEEDED` before `step.started`.
- `executeStep` returns its usage; `streamWorkflow` adds it to the aggregate.
  There is one accounting path, so nothing is double counted. Failed and
  aborted steps contribute their usage.
- The workflow duration dimension uses `Date.now() - workflowStart`, not a sum
  of step durations. The workflow aggregate's `durationMs` is workflow
  wall-clock; `model` is omitted; `reported` is the OR of the steps.
- Loops recompute the remainder each iteration; a step budget applies per
  invocation. A loop therefore multiplies a step budget; use a workflow budget
  for a total cap.
- A parallel group computes the remainder once at group start and passes it to
  every branch; the results are summed after the group. The group can overshoot
  by the in-flight runs.
- The aborted result carries the aggregate, including the aborting step. A
  failed workflow wraps the error at `workflow.failed` with
  `details: { ...previous, usage }`.

## 7. Usage Record

- `maxTokens` and `RunUsage.totalTokens` use the same formula as OpenCode's
  `TokenUsage.total()`: input + output + reasoning + cache read + cache write.
  The formula is computed locally; `@opencode/schema` is not a dependency.
- `reported` is true when a usage source delivered values, even if they are
  zero. With `reported: false`, cost and token budgets cannot constrain the
  provider; turns and duration still work. This is recorded honestly, not
  treated as enforcement.
- `turns` counts model steps. `attempts` is a run-scoped count across retries
  and model fallback (the existing per-model attempt counter is not reused).
- `model` is the last model that produced a step, mapped from
  `{ providerID, id }` to `{ providerID, modelID: id }`.
- `tools` counts started/completed/failed per tool name, deduplicated by call
  id.
- `durationMs` is run wall-clock, or workflow wall-clock on an aggregate.
  `addRunUsage` ignores it; the caller sets it once.
- Usage is recorded for completed, aborted and failed runs. A failed run's
  usage is on `run.failed.usage`; a step failure carries it in the workflow
  aggregate and the failed workflow error details.
- The parent session total is assumed not to include child/subagent sessions;
  the gated two-step assertion verifies the primary session, not children.
  Child accounting is a tracked follow-up.
- The workflow aggregate omits `model` and sums numeric fields, turns,
  attempts and tool counts.

## 8. Mode Support

- **Embedded, client and isolated:** all consume the same event stream.
  `sessions.get` and `sessions.interrupt` are optional adapters; the bundled
  `ClientLike`/`EmbeddedLike` surfaces have both. The adapters map the SDK
  `SessionInfo` to `SessionUsage` and normalise interrupt's return.
- If a host lacks `interrupt`, budget enforcement fails the run at the first
  exceedance but cannot stop the agent. If it lacks `get`, the baseline state
  machine in §6 applies.
- Isolated mode keeps a fresh session per attempt, so a zero baseline is exact.
- Embedded/client may reuse a caller session; only the run's delta counts.

## 9. Security and Limits

- A budget is an operational guardrail, not a security boundary. A custom or
  compromised provider can under-report usage; a malicious agent can do work
  outside model calls. `maxDurationMs` bounds wall-clock but does not kill a
  process.
- A single provider step can overshoot before the next event; only a proxy or
  process limit is exact.
- Partial output and workspace changes remain after a budget stop. The error
  carries up to 64 KiB of text.
- `interrupt` is the only stop. A failed run does not tear down the executor;
  an ignored interrupt keeps spending until `Foundry.close()`.
- Embedded/client can delegate to subagent sessions via `task`/`subagent`;
  those sessions are assumed outside the primary session's budget (see §7).
  Isolated mode denies those tools. The gap is documented and tracked as a
  follow-up.
- Usage may contain provider/model identifiers; it is recorded in events and
  results.

## 10. Testing

- Validation and composition: every dimension, empty/unknown/invalid, min
  composition, step cannot widen workflow, zero remaining refuses, `maxCost: 0`.
- Usage extraction from fake events: baseline state machine, cumulative deltas,
  reused session, fallback to step/recorded events, monotonic max, turns,
  model mapping, tool id dedupe, unreported usage, totalTokens with a two-step
  sum, `reported` with zero values.
- Runtime: a budget trip is `run.failed` `BUDGET_EXCEEDED`, not aborted or
  completed; the tripping snapshot is in details; `withAttemptDetails`
  preserves output/usage; interrupt called once and its rejection swallowed;
  duration trip wakes immediately; no retry (trip with no progress); cumulative
  across a retry/fallback; caller abort wins; usage on every early-exit path;
  adapter mapping; `get` unavailable fallback.
- Workflow: effective budget, preflight before `step.started` with existing
  error precedence, skipped `when`, aggregate on completion/abort/failure,
  no double counting, loop per invocation, parallel group remainder, workflow
  duration wall-clock, failed-error details, all-skipped zeros.
- Gated isolated: `maxTurns: 2` (at-or-over semantics mean `1` trips on the
  first turn, so `2` exercises the interrupted second turn) and `maxTokens: 1`
  against the stub provider; `BUDGET_EXCEEDED`, normal teardown. A generous
  two-step run asserts `totalTokens >= 4` and `turns >= 2`; the stub must report
  one prompt and one completion token on every path (streaming chat text and tool
  calls), including a final `usage` chunk on streamed chat responses.
- Docs, threat model, roadmap.

## 11. Phasing

1. `Budget` types, validation, composition and the `RunUsage`/error type
   additions.
2. Session usage tracker (baseline state machine, monotonic sources, turns,
   tools, reconcile).
3. Optional `get`/`interrupt` adapters; runtime enforcement across attempts;
   `RunInput.budget` validation, `RunResult.usage`, `run.failed.usage`, details
   preservation.
4. Workflow budgets, preflight, single-path aggregate, failed/aborted usage.
5. Gated test, guides, threat model, roadmap, follow-ups.

## 12. Decisions

- Enforcement opt-in; usage recording always on.
- Hard stop on exceedance, partial output preserved; no retry.
- Cost/tokens/turns/duration; no non-model work.
- `sessions.get` is authoritative when available; the event sources are the
  live/fallback values, monotonic.
- Per-run limits strict; workflow budgets exact sequentially, best-effort in
  parallel.
- Unreported usage is recorded honestly; it cannot constrain cost/tokens.
- Step budgets per loop invocation; a workflow budget is the total cap.
- Preflight after `when` but before `step.started`, preserving existing error
  precedence.
- Aborted workflows record usage, including the aborting step.
- No per-run container teardown; interrupt is the only stop.
- Descendant sessions excluded in embedded/client and denied in isolated;
  tracked as a follow-up.
