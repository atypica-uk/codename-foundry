# Runtime Resilience — Design

**Date:** 2026-12-01
**Status:** Proposed
**Roadmap item:** H3
**Source:** issue #28 lesson 2

---

## 1. Intent

Today a failed model call can end as `run.completed` with empty output: the
runtime stops on `sessions.wait()`, which resolves before OpenCode emits
`session.execution.failed`, and the translator ignores execution events. This
design first fixes that masking bug, then classifies failures, retries transient
ones on the same model in a fresh session, falls back through an ordered model
list when a model is unavailable, and checks every configured model before the
first run.

## 2. Goals

- Failures reported by the runtime as execution events surface as `run.failed`.
- `ModelPolicy` tiers may hold one model or an ordered list of models.
- Failures classify as **environment** (fail fast), **retryable** (backoff and
  retry), or **model unavailable** (move to the next model).
- Retries use exponential backoff and a fresh session, and never duplicate
  output: retry and fallback happen only before any progress is emitted.
- Every configured model is checked against the runtime's model list before the
  first run; a typo fails loudly with `MODEL_UNAVAILABLE`.
- Retries and fallbacks are observable through the event stream.
- Existing single-model policies and custom/injected hosts keep working.
- Workflow steps preserve the failure kind, so later workflow retry work has
  something to switch on.

## 3. Non-Goals

- Mid-stream retry. Once text or tool activity has been emitted, a failure is
  final for that run; restarting would duplicate output.
- Provider-level retry (OpenCode has its own), circuit breakers, jitter, or
  cross-run budgets.
- Retry, backoff or model fallback when the caller supplied
  `RunInput.sessionID`; the caller owns that session's lifecycle.
- Deleting sessions beyond a best-effort remove when the host supports it.
- Per-model retry overrides, provider alias/canonical resolution, or validating
  models for inline descriptors that are not in the catalog.

## 4. Design

### 4.1 Terminal detection

Subscribe to events **before** prompting, then treat the first execution event
for the run's session as terminal:

- `session.execution.succeeded` → success;
- `session.execution.failed` → failure, using `data.error` (a
  `SessionStructuredError` with `type`, `message`, optional `status`,
  `response.body`, `retryAfterMs`);
- `session.execution.interrupted` → aborted.

Text and tool events are translated and yielded as today. `sessions.wait()` is
only a hint: when it resolves and no execution event has arrived, the loop keeps
reading events for a short grace period (250 ms) and then concludes success, so
hosts that never emit execution events keep their current behaviour. The grace
is also what captures an execution event that races just behind `wait()`.

A structured error becomes a `FoundryError` through the classifier (§4.3), so a
provider failure never becomes an empty successful run.

### 4.2 Ordered model lists

```ts
type TierModels = ConcreteModel | ConcreteModel[];   // at least one
tiers: { fast: TierModels; balanced: TierModels; powerful: TierModels };
```

`defineModelPolicy` accepts the union; an empty array is invalid. A new
`resolveModels(ref, policy): ConcreteModel[]` returns the ordered candidates
(explicit ref → one; tier → its list; absent → default tier). `resolveModel`
keeps its signature and returns the first candidate, so the bridge is unchanged.

### 4.3 Error kinds and classification

`FoundryError` gains `kind: "environment" | "retryable" | "model_unavailable"`
(default `"environment"`; `retryable: true` implies `"retryable"`; `retryable`
is derived from kind when not passed). A classified failure uses code
`MODEL_UNAVAILABLE` when kind is `model_unavailable`, otherwise `RUN_FAILED`.
Preflight failures use `MODEL_UNAVAILABLE` too. `WorkflowError` and the
orchestration step wrapper propagate `kind` and `retryable`.

`classifyRunError(value)` accepts Errors, structured event errors and unknown
values, and reads `message`, `type`, `status`, `response.body`, `detail`,
`reason` and the cause chain. Priority:

1. `AbortError` → environment (never retried).
2. Explicit `status`: 408/425/429 and 5xx → retryable; other 4xx → environment,
   except a 404 whose text names a model/provider → model_unavailable.
3. Structured `type`/`message` naming a model/provider plus "not found",
   "unknown", "unavailable", "does not exist" or "no such" → model_unavailable.
4. Reason `Transport`/`MalformedResponse` → retryable.
5. Transient phrases (timeout, rate limit, fetch failed, socket hang up,
   ECONNRESET/ECONNREFUSED/ETIMEDOUT/ENOTFOUND/ENETUNREACH/EAI_AGAIN, UND_ERR_*)
   → retryable.
6. Otherwise environment.

Explicit 4xx statuses are checked before phrase matching so an auth or bad
request error that happens to say "timeout" is not retried.

### 4.4 Retry and fallback

For a run, resolve the model list once. A caller-supplied `input.sessionID`
disables both retry and fallback: one attempt, on that session.

Each attempt has a **prepare** phase (create a session if needed, switch agent
and model) and a **run** phase (prompt and stream until terminal).

- Prepare failure:
  - without a caller session, `model_unavailable` → next model;
  - anything else, or prepare failure on a caller session → fail.
  - A session created by a prepare that then fails is removed best-effort.
- Run failure before any `text.delta` or tool event:
  - without a caller session, `model_unavailable` → next model, attempts reset;
  - `retryable` and attempts remain → sleep
    `min(baseDelayMs * 2^(failedAttempt-1), maxDelayMs)`, then retry the same
    model;
  - otherwise → fail.
- Failure after progress, or all candidates exhausted → fail.

The final error carries `details: { attempts, models }`, where `models` lists
only the models actually tried, in order. A best-effort `sessions.remove` is
called for each failed attempt's created session.

### 4.5 Events

Add one public event:

```ts
{ type: "run.retrying"; runID; attempt; model: ConcreteModel; delayMs; error: FoundryError }
```

It is emitted after the backoff sleep (or immediately for a fallback), just
before the next attempt, so an abort during the sleep does not announce a retry
that never happens. `attempt` is the attempt number about to start and
`delayMs` is the delay already waited. `run.started` stays once per run, after
the first successful preparation; its `sessionID` is the first session, which
may later be removed after a retry while `run.completed` reports the final
session. The guide must state that.

### 4.6 Model check

After the host exists and before the first run for a directory, the runtime
calls its model list once and compares every configured model with it: all tier
entries (every tier, not just the default) plus explicit
`{ providerID, modelID }` overrides on every catalog agent. A missing model
fails the run before `run.started` with
`FoundryError({ code: "MODEL_UNAVAILABLE", kind: "environment", details: { missing } })`.
Successful checks are cached per directory; failures are not.

The check is skipped, without caching, when:

- `FoundryConfig.validateModels === false`;
- the host does not expose `models.list`;
- the caller supplied `input.sessionID`;
- `models.list` throws or is aborted;
- the list is **empty** — a cold embedded host returns no models until its
  asynchronous models.dev refresh completes, so an empty list means "unknown",
  not "everything is missing".

### 4.7 Configuration

`FoundryConfig` gains:

```ts
retry?: { attempts?: number; baseDelayMs?: number; maxDelayMs?: number };
validateModels?: boolean;
```

Defaults: `attempts: 3` (including the first), `baseDelayMs: 250`,
`maxDelayMs: 5_000`, `validateModels: true`. Values are validated at
`createFoundry` (attempts ≥ 1, delays ≥ 0) and invalid values throw
`INVALID_DESCRIPTOR`.

## 5. Files

- Modify: `src/descriptors/model.ts` (union, `resolveModels`)
- Modify: `src/runtime/errors.ts` (`kind`, `MODEL_UNAVAILABLE`)
- Create: `src/runtime/resilience.ts` (classifier, retry config, backoff)
- Modify: `src/runtime/foundry.ts` (terminal detection, attempts, model check)
- Modify: `src/runtime/runtime.ts` (optional `models.list` + signal,
  `sessions.remove`)
- Modify: `src/runtime/events.ts` (`run.retrying`)
- Modify: `src/config/config.ts` (retry, validateModels)
- Modify: `src/orchestration/errors.ts` and `src/orchestration/run.ts`
  (propagate kind/retryable)
- Modify: `src/index.ts` (export `FoundryErrorKind`, `RetryConfig`,
  `TierModels`, `resolveModels`, `classifyRunError`)
- Tests: model, errors, resilience (new), runtime, foundry, events
- Docs: runtime, agents, getting-started if it shows tiers; regenerate API
- Roadmap: move H3 to Done in the implementation PR

## 6. Testing

- Model policy: union accepted; empty list rejected; order preserved; explicit
  ref single; existing single-tier test updated for the union.
- Terminal detection: execution.failed → run.failed with the structured error's
  message/kind; execution.succeeded → completed; interrupted → aborted;
  subscribe happens before prompt; a failure emitted after `wait()` resolves is
  still captured; a host with no execution events still completes via the grace.
- Classifier table: transport, malformed, 408/425/429/503, timeout phrase,
  model-not-found both word orders, 401/400, 4xx-with-timeout-text,
  AbortError, unknown.
- Retry: transient no-output failure then success (2 sessions, retry event after
  the delay); failure after a text delta → no retry; caller session → one
  attempt, no retry/fallback/remove; exhausted → classified error with
  `details.attempts`/tried models; retryable prepare failure → no retry.
- Fallback: first model unavailable, second succeeds (event names second,
  delay 0); all unavailable → `MODEL_UNAVAILABLE`; fallback after progress →
  no fallback.
- Model check: every tier checked; explicit agent overrides checked; cached per
  directory; empty list skips and does not cache; throwing/aborted list skips;
  `validateModels: false` skips; caller session skips; missing model fails
  before `run.started` and creates no session.
- Workflow: a step failure's `WorkflowError.kind`/`retryable` match the run
  error.
- Abort during sleep → `run.completed` aborted, no retry event.

## 7. Decisions and Risks

- **Fixing terminal detection is part of H3.** Without it, retry/fallback is
  unreachable and failures silently succeed; it is the first implementation
  task and can land as its own PR.
- **Partial-output rule** is deliberate: correct streaming beats recovery.
- **Heuristic classification** can misfile an error; the conservative default is
  environment (fail fast), and explicit HTTP status wins over phrase matching.
- **Cold-start model lists are empty**, so an empty list is treated as unknown.
  A partial list could still hide a typo until the refresh completes;
  `validateModels: false` is the escape hatch.
- **First-run check is bounded by the caller's signal but has no internal
  timeout.** A hung list call with no signal does not block a run because the
  check is awaited; document that a signal should be passed for interactive use.
  (If this proves painful, a timeout is a follow-up.)
- **Leaked sessions** are best-effort cleanup, not correctness.
