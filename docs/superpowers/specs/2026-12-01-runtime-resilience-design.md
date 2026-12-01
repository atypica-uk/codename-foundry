# Runtime Resilience — Design

**Date:** 2026-12-01
**Status:** Proposed
**Roadmap item:** H3
**Source:** issue #28 lesson 2

---

## 1. Intent

Today a failed model call fails the whole run: there is no retry, no fallback,
and a typo in a model policy is discovered only when a run dies. This design
classifies failures, retries transient ones on the same model in a fresh
session, falls back through an ordered model list when a model is unavailable,
and checks every configured model before the first run.

## 2. Goals

- `ModelPolicy` tiers may hold one model or an ordered list of models.
- Failures classify as **environment** (fail fast), **retryable** (backoff and
  retry), or **model unavailable** (move to the next model in the tier).
- Retries use exponential backoff and a fresh session, and never duplicate
  output: a run is retried only before it emits any progress.
- Every configured model is checked against the runtime's model list before the
  first run; a typo fails loudly with `MODEL_UNAVAILABLE`.
- Retries and fallbacks are observable through the event stream.
- Existing single-model policies and custom/injected hosts keep working.

## 3. Non-Goals

- Mid-stream retry. Once text or tool activity has been emitted, a failure is
  final for that run; restarting would duplicate output in the consumer's view.
- Provider-level retry (OpenCode already has its own), circuit breakers, jitter,
  or retry budgets shared across runs.
- Retry, backoff or model fallback when the caller supplied
  `RunInput.sessionID`; the caller owns that session's lifecycle.
- Automatic deletion of failed-attempt sessions beyond a best-effort remove when
  the host supports it.
- Per-model retry overrides or a general resilience plugin.

## 4. Design

### 4.1 Ordered model lists

```ts
type ModelList = ConcreteModel | ConcreteModel[];   // at least one
tiers: { fast: ModelList; balanced: ModelList; powerful: ModelList };
```

`defineModelPolicy` accepts the union; an empty array is invalid. A new
`resolveModels(ref, policy): ConcreteModel[]` returns the ordered candidates
(explicit ref → one; tier → its list; absent → default tier). `resolveModel`
keeps its signature and returns the first candidate, so the bridge's per-agent
model transform and default-model setup are unchanged.

### 4.2 Error kinds

`FoundryError` gains `kind: "environment" | "retryable" | "model_unavailable"`
(default `"environment"`; when omitted, `retryable: true` implies
`"retryable"`). `retryable` stays for compatibility and is derived from kind
when not passed.

A classifier wraps runtime failures:

- **model_unavailable** — provider/model not found or unknown (messages naming
  a model/provider plus "not found", "unknown", "unavailable"; a 404 detail
  naming a model).
- **retryable** — transport/timeouts/socket errors, `ClientError` reasons
  `Transport` and `MalformedResponse`, HTTP 408/425/429 and 5xx seen in error
  details, and common transient phrases ("timeout", "rate limit", "fetch
  failed", "socket hang up", "ECONNRESET", "ETIMEDOUT", "ENETUNREACH").
- **environment** — everything else, including authentication, bad requests and
  configuration errors.

The classifier is heuristic because `ClientError` exposes only a reason and a
detail string. It never retries an `AbortError` or a user-aborted run.

### 4.3 Retry and fallback

For a run, resolve the model list once. A caller-supplied `input.sessionID`
disables both retry and fallback: one attempt, on that session, and the caller
owns its lifecycle.

Each attempt has a **prepare** phase (create a session if needed, switch agent
and model) and a **run** phase (prompt and stream until the terminal event).

- Prepare failure:
  - `model_unavailable` → emit `run.retrying` and move to the next model
    immediately;
  - anything else → fail (no same-model retry; preparation is not a model call).
- Run failure before any `text.delta` or tool event:
  - `model_unavailable` → next model, attempt count reset;
  - `retryable` and attempts remain → sleep `baseDelayMs * 2^(attempt-1)`
    (capped at `maxDelayMs`), then retry the same model;
  - otherwise → fail.
- Failure after progress was emitted, or after all candidates are exhausted →
  fail.

The classified error carries `details: { attempts, models }` so the final
failure records what was tried. A best-effort `sessions.remove` is called for a
failed attempt's session when the host exposes it.

### 4.4 Events

Add one public event:

```ts
{ type: "run.retrying"; runID; attempt; model: ConcreteModel; delayMs; error: FoundryError }
```

It is emitted before the sleep or fallback, naming the model that will be tried
next. It carries no session ID: the next session is created after the sleep, so
there is nothing truthful to report yet. `run.started` stays once per run, after
the first successful preparation; a fallback during preparation can therefore
emit `run.retrying` just before `run.started`. Consumers that need per-attempt
detail read `attempt` and `model`.

### 4.5 Model check

After the host exists and before the first run for a directory, the runtime
calls its model list once and compares every configured model with it: all tier
entries plus any explicit `{ providerID, modelID }` override on an agent. A
missing model fails the run before `run.started` with
`FoundryError({ code: "MODEL_UNAVAILABLE", kind: "environment", details: { missing } })`.
Successful checks are cached per directory; failures are not cached.

If the list call itself fails, the check is skipped for that run and retried on
the next; it must not turn a flaky provider listing into a new outage. The check
is also skipped when:

- `FoundryConfig.validateModels === false` (new option, default `true`);
- the host does not expose `models.list` (custom or injected hosts, including
  the existing fake hosts);
- the caller supplied `input.sessionID`.

`Host` and the client adapter gain an optional
`models.list({ location }) => Promise<Array<{ providerID, modelID }>>`; the
embedded adapter maps `OpenCode.model.list` (`{ data }` → pairs).

### 4.6 Configuration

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
- Modify: `src/runtime/errors.ts` (`kind`, new `MODEL_UNAVAILABLE` code)
- Create: `src/runtime/resilience.ts` (classifier, retry config defaults, backoff)
- Modify: `src/runtime/foundry.ts` (attempt loop, fallback, model check, retry config)
- Modify: `src/runtime/runtime.ts` (optional `models.list`, optional `sessions.remove`, client adapter)
- Modify: `src/runtime/events.ts` (`run.retrying` event)
- Modify: `src/config/config.ts` (retry + validateModels)
- Modify: `src/index.ts` if new public types need re-export
- Tests: `test/descriptors/model.test.ts`, `test/runtime/errors.test.ts`,
  `test/runtime/resilience.test.ts` (new), `test/runtime/foundry.test.ts`,
  `test/runtime/runtime.test.ts`, `test/bridge/plan.test.ts` if affected
- Docs: `docs/guide/runtime.md`, `docs/guide/agents.md` (tier lists),
  `docs/guide/getting-started.md` if it shows tiers; regenerate `docs/api`
- Roadmap: move H3 to Done in the implementation PR

## 6. Testing

- Model policy: union accepted; empty list rejected; `resolveModels` order;
  `resolveModel` returns the first.
- Classifier: table-driven synthetic errors for each kind, including
  `ClientError("Transport")`, an `UnexpectedStatus` detail with 429/503/401, a
  model-not-found message, `AbortError`, and unknown errors.
- Retry: transient failure with no output → second attempt succeeds, two session
  creations, `run.retrying` emitted with attempt 2 and a delay; failure after a
  text delta → no retry; `input.sessionID` → no retry and no fallback;
  attempts exhausted → classified failure with `details.attempts`.
- Prepare failure: `sessions.create`/`switchModel` environment error → one
  attempt, no sleep; model-unavailable during prepare → next model.
- Fallback: first model throws model-unavailable, second succeeds; event names
  the second model; all unavailable → `MODEL_UNAVAILABLE`.
- Backoff: configured delays are used (0/1 ms in tests); cap respected.
- Model check: missing model fails before `run.started`; complete list passes;
  explicit agent overrides are included; cached per directory (one list call);
  a throwing list is skipped for that run; `validateModels: false` and hosts
  without `models.list` skip.
- Abort during sleep stops promptly and resolves `aborted`, not a retry.

## 7. Decisions and Risks

- **Partial-output rule** is deliberate: correct streaming beats recovery. A
  mid-stream timeout surfaces as a failure; the consumer can re-run knowingly.
- **Heuristic classification** can misfile an error. The conservative default is
  environment (fail fast), so a missed transient error costs one failed run, not
  silent corruption. The classifier lives in one function with a table test.
- **First-run check can fail on a stale provider cache** and block work that
  would have succeeded. `validateModels: false` is the escape hatch; the check
  never runs against injected/custom hosts that cannot list models.
- **Leaked sessions**: without `sessions.remove`, retries leave empty/failed
  sessions in the host. Cleanup is best-effort and optional, not a correctness
  requirement.
