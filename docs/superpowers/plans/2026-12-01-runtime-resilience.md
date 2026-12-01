# Runtime Resilience Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Surface execution failures from events, classify them, retry transient ones with backoff, fall back through ordered model lists, and check configured models before the first run.

**Architecture:** Error kinds and a heuristic classifier; event-based terminal detection in the run loop; ordered tier lists; optional `models.list`/`sessions.remove` on the host; a first-run model check; a prepare/run attempt loop that emits `run.retrying`.

**Tech Stack:** TypeScript, Zod 4, Vitest, mise.

**Spec:** `docs/superpowers/specs/2026-12-01-runtime-resilience-design.md`

**Delivery:** Tasks 1–2 (failure surfacing + classifier) can land as one PR; Tasks 3–7 as a second. Task 7 assumes both.

## Global Constraints

- No comments in `src/` except JSDoc on exported symbols; no new dependencies.
- `resolveModel` keeps returning a single model (the first candidate); `resolveModels` is new.
- `FoundryError.kind` defaults to `"environment"`; `retryable: true` implies `"retryable"`; `retryable` is derived from kind when not passed. A classified failure uses code `MODEL_UNAVAILABLE` only when kind is `model_unavailable`.
- Explicit HTTP status beats phrase matching: 408/425/429/5xx retryable; other 4xx environment except 404-naming-a-model.
- Terminal detection: subscribe before prompt; `session.execution.{succeeded,failed,interrupted}` are terminal; `wait` is a hint followed by a 250 ms grace.
- Retry and fallback are disabled when `RunInput.sessionID` is supplied, including during preparation.
- Retry and fallback happen only before any `text.delta` or tool event.
- Backoff: `min(baseDelayMs * 2^(failedAttempt-1), maxDelayMs)`; defaults `attempts: 3`, `baseDelayMs: 250`, `maxDelayMs: 5000`.
- Model check: before `run.started`; every tier and every catalog agent's explicit model; missing → `MODEL_UNAVAILABLE`; skip without caching on throw, abort, empty list, caller session, `validateModels: false`, or a host without `models.list`.
- Every task ends with `mise run test && mise run typecheck` green and a commit.

## Review Focus

- A real provider failure is never reported as `completed`: `session.execution.failed` must win even when `wait()` resolved first.
- An explicit 401/400 that mentions "timeout" is environment, not retryable.
- Retry never duplicates output: any text/tool event before failure disables retry and fallback.
- Caller-supplied `sessionID` gets exactly one attempt, including no prepare-time fallback.
- A cold embedded host returns an empty model list; that skips the check rather than failing every run.
- Every tier is checked, not just the default, and agent overrides are included in the cached check.
- Abort during backoff produces no retry event and resolves `aborted`.
- `WorkflowError` keeps the run failure's kind/retryable.

---

### Task 1: Error kinds, classifier, retry helpers, workflow propagation

**Files:**
- Modify: `src/runtime/errors.ts`
- Create: `src/runtime/resilience.ts`
- Modify: `src/orchestration/run.ts`
- Modify: `src/index.ts`
- Test: `test/runtime/errors.test.ts`, `test/runtime/resilience.test.ts` (new), `test/orchestration/run.test.ts`

**Interfaces:**
- Produces: `FoundryErrorKind`, `FoundryError.kind`, code `MODEL_UNAVAILABLE`; `RetryConfig`, `DEFAULT_RETRY`, `resolveRetryConfig`, `retryDelayMs`, `classifyRunError`; public exports for all of these.

- [ ] **Step 1: Add failing tests**

`test/runtime/errors.test.ts`: default kind `"environment"`; `kind: "retryable"` makes `retryable` true; `retryable: true` implies kind `"retryable"`; explicit kind with `retryable: false` keeps false.

`test/runtime/resilience.test.ts` table (`classifyRunError` returns `FoundryError` with the expected kind and message, preserving cause):

| Input | Kind |
|---|---|
| `Object.assign(new Error("boom"), { reason: "Transport" })` | retryable |
| `Object.assign(new Error("bad"), { reason: "MalformedResponse" })` | retryable |
| `{ type: "provider.invalid-request", message: "Upstream request failed", status: 400 }` | environment |
| `{ type: "provider.invalid-request", message: "Upstream request failed: Model is unavailable.", status: 400 }` | model_unavailable |
| `{ type: "provider.no-route", message: "Model unavailable: nope/nope-404" }` | model_unavailable |
| `{ message: "model not found", status: 404 }` | model_unavailable |
| `Object.assign(new Error("denied"), { reason: "UnexpectedStatus", detail: "401 unauthorized: request timed out" })` | environment |
| `{ type: "provider.invalid-request", message: "Upstream request failed", status: 429 }` | retryable |
| `{ type: "provider.error", message: "gateway", status: 503 }` | retryable |
| `new Error("request timed out")` | retryable |
| `new Error("model nope-404 not found for provider p")` | model_unavailable |
| `new Error("unknown model: foo")` | model_unavailable |
| `{ message: "denied", status: 401 }` | environment |
| `{ message: "denied: model not found", status: 401 }` | environment |
| `{ message: "bad request", status: 400, response: { body: "request id 503" } }` | environment |
| `{ message: "invalid request: timeout", status: 400 }` | environment |
| `Object.assign(new Error("aborted"), { name: "AbortError" })` | environment |
| `"weird"` | environment |

Also: `classifyRunError` for kind `model_unavailable` returns `code: "MODEL_UNAVAILABLE"`, otherwise `"RUN_FAILED"`. Retry helpers:
```ts
expect(resolveRetryConfig()).toEqual({ attempts: 3, baseDelayMs: 250, maxDelayMs: 5000 });
expect(resolveRetryConfig({ attempts: 2, baseDelayMs: 10 })).toEqual({ attempts: 2, baseDelayMs: 10, maxDelayMs: 5000 });
expect(() => resolveRetryConfig({ attempts: 0 })).toThrowError(/Invalid retry config/);
expect(() => resolveRetryConfig({ baseDelayMs: -1 })).toThrowError(/Invalid retry config/);
expect(retryDelayMs({ attempts: 3, baseDelayMs: 100, maxDelayMs: 250 }, 1)).toBe(100);
expect(retryDelayMs({ attempts: 3, baseDelayMs: 100, maxDelayMs: 250 }, 2)).toBe(200);
expect(retryDelayMs({ attempts: 3, baseDelayMs: 100, maxDelayMs: 250 }, 3)).toBe(250);
```

`DEFAULT_RETRY` is frozen; `resolveRetryConfig` returns a fresh object.
```ts
export const DEFAULT_RETRY = Object.freeze({ attempts: 3, baseDelayMs: 250, maxDelayMs: 5000 });
```

In `test/orchestration/run.test.ts`, add: a scripted run failure carrying `kind: "retryable"` surfaces a `WorkflowError` with `kind: "retryable"` and `retryable: true`.

- [ ] **Step 2: Run and verify failure**

Run: `pnpm exec vitest run test/runtime/errors.test.ts test/runtime/resilience.test.ts test/orchestration/run.test.ts`
Expected: fail — kind, module and workflow propagation missing.

- [ ] **Step 3: Implement**

`src/runtime/errors.ts`: add `MODEL_UNAVAILABLE` to the code union; add
```ts
export type FoundryErrorKind = "environment" | "retryable" | "model_unavailable";
```
options `kind?: FoundryErrorKind`; class `readonly kind`; constructor:
```ts
this.kind = options.kind ?? (options.retryable ? "retryable" : "environment");
this.retryable = options.retryable ?? this.kind === "retryable";
```

`src/runtime/resilience.ts`:
```ts
export interface RetryConfig { attempts: number; baseDelayMs: number; maxDelayMs: number; }
export const DEFAULT_RETRY: RetryConfig = { attempts: 3, baseDelayMs: 250, maxDelayMs: 5000 };
export function resolveRetryConfig(input: Partial<RetryConfig> = {}): RetryConfig; // returns a fresh object
export function retryDelayMs(config: RetryConfig, failedAttempt: number): number;
export function classifyRunError(value: unknown): FoundryError;
```
Validation throws `FoundryError({ code: "INVALID_DESCRIPTOR", message: "Invalid retry config: ..." })`.
Classifier reads `message`, `type`, `status`, `response?.body`, `detail`, `reason`, `name`, and the cause chain. Resolve a status from the numeric field only; scan text for a 4xx/5xx only when the numeric field is absent. Apply this priority exactly:
1. `AbortError` → environment.
2. 408/425/429 or 5xx → retryable.
3. 401/403 → environment.
4. model/provider phrase (either word order) → model_unavailable.
5. other 4xx → environment.
6. `Transport`/`MalformedResponse` reason → retryable.
7. transient phrase → retryable.
8. else environment.
Derive `code` from kind. Return a new `FoundryError` with the original message and `cause: value` unless the value already is one. `DEFAULT_RETRY` is frozen with `Object.freeze`; `resolveRetryConfig` returns a fresh object.

`src/orchestration/run.ts`: when wrapping a step's `run.failed`, copy `error.kind` and `error.retryable` into the `WorkflowError` (its options already extend `FoundryErrorOptions`, so no `errors.ts` change is needed).

`src/index.ts`: export `FoundryErrorKind`, `RetryConfig`, `DEFAULT_RETRY`, `resolveRetryConfig`, `retryDelayMs`, `classifyRunError`.

- [ ] **Step 4: Run tests and commit**

Run: `mise run test && mise run typecheck`
```bash
git add src/runtime/errors.ts src/runtime/resilience.ts src/orchestration/run.ts src/index.ts test/runtime test/orchestration
git commit -m "feat(runtime): classify failures and propagate their kind"
```

---

### Task 2: Event-based terminal detection

**Files:**
- Modify: `src/runtime/foundry.ts`
- Test: `test/runtime/foundry.test.ts`

**Interfaces:**
- Consumes: `classifyRunError` from Task 1.
- Produces: execution events end a run; `run.failed` carries a classified error.

- [ ] **Step 1: Add failing tests**

Using an extended `fakeHost` that can script event timing, record subscribe/prompt order, and expose a never-ending stream, add raw-event scripts:
- `session.execution.failed` with `data: { sessionID, error: { type: "provider.no-route", message: "Model unavailable: nope/nope-404" } }` → `run()` rejects with `code: "MODEL_UNAVAILABLE"` and that message; no `run.completed`.
- `session.execution.succeeded` → completed.
- `session.execution.interrupted` with reason `"user"` → completed with status `"aborted"`.
- failure event emitted after `wait` resolves (script pushes the event after a tick) → still rejects.
- `wait` resolves and the stream then goes silent without ending → completes via the 5 s deadline (use fake timers; assert the run resolves).
- `execution.started` arrives 100 ms after `wait`, terminal event at 300 ms → still captured (deadline re-evaluated; fake timers).
- host emits only `execution.failed` (no `started`) 300 ms after `wait` → captured.
- subscribe-before-prompt: fake host records call order; assert `subscribe` precedes `prompt`.
- legacy host with no execution events: wait resolves and the raw stream ends → completed.
- the existing never-ending-stream test still completes quickly (single deadline; active legacy stream completes at the first deadline).
- a host that emits `execution.started` then ends without a terminal event → `run.failed` (fail closed), not completed.
- `execution.started` arrives before `wait` and the terminal event 300 ms after `wait` → still captured (deadline extended).
- `execution.started`, `wait` resolves, stream silent, no terminal → `run.failed` after the 5 s deadline (fake timers).
- an aborted signal with a stream that ends without a terminal event → status `"aborted"`.
- the existing mid-run abort test still passes.
- text deltas still stream before an execution failure.

- [ ] **Step 2: Run and verify failure**

Run: `pnpm exec vitest run test/runtime/foundry.test.ts`
Expected: fail — the current loop breaks on `wait` and ignores execution events.

- [ ] **Step 3: Implement**

In `stream`:
1. Subscribe before calling `prompt` with a per-run `AbortController` (`events.subscribe({ signal })`); on exit abort it, abandon any pending read with a rejection handler, and do not await `iterator.return()`.
2. Await `prompt`, then start `sessions.wait()` as a hint, converting rejection to resolution (`.then(() => {}, () => {})`) so a late rejection is handled and the loop always wakes.
3. Keep one pending `iterator.next()` promise. Race it against a `waitResolved` promise from the start; when `waitResolved` wins, install a 250 ms deadline and keep racing the same pending read (never start a second concurrent read).
4. Inspect raw events for the run's session before translating:
   - any `session.execution.*` sets `executionSeen`;
   - `session.execution.succeeded` → success, break;
   - `session.execution.interrupted` → aborted, break;
   - `session.execution.failed` → `classifyRunError(raw.data.error)`, set failure, break.
5. On the 250 ms deadline: if `executionSeen`, replace with a 5 s deadline; else if an event was read within the last 250 ms, complete (active legacy stream); else replace with a 5 s deadline. Keep one deadline promise.
6. On `iterator.done` or the 5 s deadline: if the signal is aborted or an interrupted event was seen → aborted; else if `executionSeen` and no terminal event → failure `RUN_FAILED` ("runtime ended without a terminal execution event"); else → completed (legacy host).
7. Preserve current prompt/stream error handling; classify thrown errors with `classifyRunError`.

- [ ] **Step 4: Run tests and commit**

Run: `mise run test && mise run typecheck`
```bash
git add src/runtime/foundry.ts test/runtime/foundry.test.ts
git commit -m "fix(runtime): surface execution failures from events"
```

---

### Task 3: Ordered tier lists

**Files:**
- Modify: `src/descriptors/model.ts`
- Modify: `src/index.ts`
- Test: `test/descriptors/model.test.ts`

**Interfaces:**
- Produces: `tierModelsSchema`, `TierModels`, `resolveModels(ref, policy): ConcreteModel[]`; public exports.

- [ ] **Step 1: Add failing tests**

Update the existing `policy.tiers.fast.modelID` assertion to compare the whole object. Add: ordered list preserves order and `resolveModel` returns the first; empty list rejected; explicit ref resolves to one candidate; returned models are copies (mutating the result does not mutate the policy).

- [ ] **Step 2: Run and verify failure**

Run: `pnpm exec vitest run test/descriptors/model.test.ts`
Expected: fail — arrays rejected, `resolveModels` missing.

- [ ] **Step 3: Implement**

```ts
export const tierModelsSchema = z.union([concreteModelSchema, z.array(concreteModelSchema).min(1)]);
export type TierModels = z.infer<typeof tierModelsSchema>;
export function resolveModels(ref: ModelRef | undefined, policy: ModelPolicy): ConcreteModel[] {
  const selected = !ref ? policy.tiers[policy.defaultTier] : "tier" in ref ? policy.tiers[ref.tier] : ref;
  return (Array.isArray(selected) ? selected : [selected]).map((m) => ({
    providerID: m.providerID,
    modelID: m.modelID,
  }));
}
```
Use `tierModelsSchema` for all tiers; `resolveModel` returns `resolveModels(ref, policy)[0]!`. Export `TierModels` and `resolveModels` from `src/index.ts`.

- [ ] **Step 4: Run tests and commit**

Run: `mise run test && mise run typecheck`
```bash
git add src/descriptors/model.ts src/index.ts test/descriptors/model.test.ts
git commit -m "feat(model): allow ordered fallback lists per tier"
```

---

### Task 4: Host model listing and session removal

**Files:**
- Modify: `src/runtime/runtime.ts`
- Test: `test/runtime/runtime.test.ts`

**Interfaces:**
- Produces: `Host.models?: { list(input: { location: { directory: string }; signal?: AbortSignal }): Promise<Array<{ providerID: string; modelID: string }>> }`; `Host.sessions.remove?: (input: { sessionID: string }) => Promise<unknown>`; exported `EmbeddedLike`, `adaptEmbeddedToHost`.

- [ ] **Step 1: Add failing tests**

Add an embedded fake with `sessions.remove`, `model.list` returning `{ data: [{ providerID: "p", modelID: "m" }] }` and recording its second argument; assert the adapted host maps the pair, forwards the signal as `{ signal }`, and passes `remove` through. Extend the client adapter fake with `model.list`/`session.remove` (without polluting any `seen` call-order array) and assert both are exposed, mapped, and receive `{ signal }`.

- [ ] **Step 2: Run and verify failure**

Run: `pnpm exec vitest run test/runtime/runtime.test.ts`
Expected: fail — `adaptEmbeddedToHost` and `models` missing.

- [ ] **Step 3: Implement**

Add the optional `models`/`remove` members to `Host` and the corresponding required members to `ClientLike`. Export `EmbeddedLike` (`sessions` + optional remove, `events`, `model.list`, `close`) and `adaptEmbeddedToHost`, mapping model data to pairs and forwarding `signal`. The embedded branch of `createHost` returns the adapter. `adaptClientToHost` maps `client.model.list` and `client.session.remove` similarly.

- [ ] **Step 4: Run tests and commit**

Run: `mise run test && mise run typecheck`
```bash
git add src/runtime/runtime.ts test/runtime/runtime.test.ts
git commit -m "feat(runtime): expose model listing and session removal on the host"
```

---

### Task 5: First-run model check

**Files:**
- Modify: `src/config/config.ts`, `src/runtime/foundry.ts`
- Test: `test/runtime/foundry.test.ts`

**Interfaces:**
- Consumes: `Host.models`, `TierModels`, `MODEL_UNAVAILABLE`.
- Produces: `FoundryConfig.validateModels?: boolean`; missing-model failure before `run.started`.

- [ ] **Step 1: Add failing tests**

- every tier is checked: configure a missing model in `fast` while `balanced` is default → fails and lists it;
- explicit agent override is checked even when that agent is not the one running: with a non-empty list that omits it, run the valid agent while a second catalog agent declares the missing model → fails before `run.started` and `details.missing` names that model (single run, no prior cache);
- complete list → run completes; `models.list` called once across two runs in the same directory;
- empty list `{ data: [] }` → run proceeds, not cached (second run calls list again);
- `models.list` throws and aborts → run proceeds, not cached;
- `validateModels: false` → list not called;
- caller `input.sessionID` → check skipped;
- missing model → `run.failed` before `run.started`, `prompt` never called, no session created;
- `details.missing` contains every missing model as `"provider/model"`, without duplicates.

- [ ] **Step 2: Run and verify failure**

Run: `pnpm exec vitest run test/runtime/foundry.test.ts`
Expected: fail — no check.

- [ ] **Step 3: Implement**

`FoundryConfig` gains `validateModels?: boolean`. At `createFoundry`, build the configured model set once from every `plan.policy.tiers` entry and every `plan.agents` explicit model. Keep a `Set<string>` of validated directories. In `stream`, after `ensureHost()` and before any session creation, call a helper with `(host, input, directory)` that returns immediately when disabled/`input.sessionID`/no `host.models`; calls
`host.models.list({ location: { directory }, signal: input.signal })`; on throw or `data.length === 0` returns without caching; on missing throws
`new FoundryError({ code: "MODEL_UNAVAILABLE", kind: "environment", message: "Unknown model(s): ...", details: { missing } })`; otherwise caches the directory. Yield `run.failed` and return on the error.

- [ ] **Step 4: Run tests and commit**

Run: `mise run test && mise run typecheck`
```bash
git add src/config/config.ts src/runtime/foundry.ts test/runtime/foundry.test.ts
git commit -m "feat(runtime): check configured models before the first run"
```

---

### Task 6: Retry, fallback and `run.retrying`

**Files:**
- Modify: `src/runtime/events.ts`, `src/config/config.ts`, `src/runtime/foundry.ts`
- Test: `test/runtime/foundry.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces: `FoundryConfig.retry`; `FoundryEvent` variant
  `{ type: "run.retrying"; runID: string; attempt: number; model: ConcreteModel; delayMs: number; error: FoundryError }`.

- [ ] **Step 1: Add failing tests**

With `retry: { attempts: 3, baseDelayMs: 20, maxDelayMs: 20 }` (nonzero so ordering and abort are observable):
- transient failure before output then success: 2 sessions, `run.retrying` emitted *after* the sleep with `attempt: 2`, `delayMs: 20`, completed result, exactly one `run.started` before it;
- failure after a text delta: one session, no retry event, failure;
- caller `sessionID`: one attempt, no retry, no fallback, no remove, including a `switchModel` model-unavailable;
- retries exhausted: `details.attempts` is the per-model attempt count at failure and `details.models` lists only tried models;
- fallback: tier `[a, b]`, `a` unavailable, `b` succeeds; event names `b`, `delayMs: 0`, `attempt: 1`; 2 sessions;
- all unavailable → `MODEL_UNAVAILABLE`;
- fallback after progress → no fallback;
- prepare failure: `switchModel` environment → one attempt, no retry event; a created session is removed;
- abort during backoff → `run.completed` aborted, no retry event, one session;
- failed-attempt session removed, successful one not.

- [ ] **Step 2: Run and verify failure**

Run: `pnpm exec vitest run test/runtime/foundry.test.ts`
Expected: fail — no retry/fallback.

- [ ] **Step 3: Implement**

Add `retry?: Partial<RetryConfig>` to `FoundryConfig`; resolve once at creation. Split `stream` into `prepare(model)` and `runAttempt(sessionID)`, and run the outer model/attempt loop from spec §4.4:
- prepare: create a session unless `input.sessionID`; switch agent/model; classify any thrown prepare error with `classifyRunError`; on failure remove a created session and apply the prepare rules (no caller-session fallback);
- emit `run.started` after the first successful preparation only;
- run attempt; track `progress` (any `text.delta`/tool event) and `deltas`;
- on failure: remove the created session best-effort; apply retry/fallback only when `!input.sessionID` and `!progress`; for a retryable retry, sleep first (abortable, timer cleared), then emit `run.retrying` with `attempt: attempt + 1` and the actual `delayMs`, and continue; for fallback, emit immediately with `attempt: 1`, `delayMs: 0`;
- final failures attach `details: { attempts, models }` while preserving `code` from `classifyRunError` and the message; abort during sleep yields `run.completed` with status `aborted`;
- add JSDoc for the event and config.

- [ ] **Step 4: Run tests and commit**

Run: `mise run test && mise run typecheck`
```bash
git add src/runtime/events.ts src/config/config.ts src/runtime/foundry.ts test/runtime/foundry.test.ts
git commit -m "feat(runtime): retry transient failures and fall back across models"
```

---

### Task 7: Docs, API reference and roadmap

**Files:**
- Modify: `docs/guide/runtime.md`, `docs/guide/agents.md`, `docs/guide/getting-started.md`
- Modify: `docs/roadmap.md`
- Regenerate: `docs/api` via `mise run docs`

- [ ] **Step 1: Update the runtime guide**

`docs/guide/runtime.md`: cover: event-based terminal detection (execution events, the 5 s assumption, aborting the subscription); ordered tier lists; the three kinds and classification priority; retry/fallback rules including pre-output-only, caller sessions, backoff and `retry` config; the `run.retrying` event added to the event union, and that `run.started.sessionID` is the first session while `run.completed` reports the final one; the first-run model check, cold/empty/aborted/failed lists skipping, `validateModels`, signal advice, and `MODEL_UNAVAILABLE`; `FoundryError.kind`.

- [ ] **Step 2: Update the agents guide**

Show an ordered tier list in the policy example; state the order is inherited by tier-targeting agents and that explicit overrides are checked too.

- [ ] **Step 3: Regenerate API docs and update the roadmap**

Run `mise run docs`. Remove H3 from `Now`; add
`- H3: Error classes, retry, model fallback and startup model check (#<PR>).`; clear F6's dependency on H3.

- [ ] **Step 4: Run all checks**

Run: `mise run test && mise run typecheck && mise run test-examples && mise run docs-check`

- [ ] **Step 5: Commit**

```bash
git add docs/guide docs/api docs/roadmap.md
git commit -m "docs: document runtime resilience"
```

---

## Self-Review

**Spec coverage:** kinds/classifier/workflow propagation → Task 1; terminal detection → Task 2; ordered tiers → Task 3; host listing/removal → Task 4; model check → Task 5; retry/fallback/event/config → Task 6; docs/roadmap → Task 7.

**Placeholder scan:** No TBD/TODO. The PR number is filled when the PR exists.

**Type consistency:** `resolveModels` returns `ConcreteModel[]`; `classifyRunError` returns `FoundryError` with kind-derived code; `Host.models.list` accepts `signal` and returns pairs; `FoundryConfig.retry` is `Partial<RetryConfig>` resolved once; the event variant uses `ConcreteModel`.

**Review Focus coverage:** real failure after `wait` → Task 2; 401-with-timeout → Task 1; no duplicate output/caller session → Task 6; empty cold list and all-tier/agent collection → Task 5; abort during sleep → Task 6; workflow kind → Task 1.
