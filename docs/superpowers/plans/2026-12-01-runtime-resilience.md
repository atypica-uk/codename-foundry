# Runtime Resilience Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Classify runtime failures, retry transient ones with backoff, fall back through ordered model lists, and check configured models before the first run.

**Architecture:** Ordered tiers and a resolver in the model descriptor; a `kind` on `FoundryError` plus a heuristic classifier and retry helpers in `src/runtime/resilience.ts`; optional `models.list`/`sessions.remove` on the host; a preparation/run attempt loop in `createFoundry` that emits `run.retrying`.

**Tech Stack:** TypeScript, Zod 4, Vitest, mise.

**Spec:** `docs/superpowers/specs/2026-12-01-runtime-resilience-design.md`

## Global Constraints

- No comments in `src/` except JSDoc on exported symbols; no new dependencies.
- `resolveModel` keeps returning a single model (the first candidate) so the bridge is unchanged; `resolveModels` is new.
- `FoundryError.kind` defaults to `"environment"`; `retryable: true` implies `"retryable"`; `retryable` is derived from kind when not passed.
- Retry and fallback are disabled when `RunInput.sessionID` is supplied.
- Retry only before any `text.delta` or tool event; never after progress.
- Backoff: `min(baseDelayMs * 2^(failedAttempt-1), maxDelayMs)`; defaults `attempts: 3`, `baseDelayMs: 250`, `maxDelayMs: 5000`.
- The model check runs before `run.started`; a missing model fails with code `MODEL_UNAVAILABLE` and `details.missing`. A throwing list skips the check for that run; successes are cached per directory.
- `validateModels` defaults to `true`; hosts without `models.list` (including existing fakes) skip the check.
- Every task ends with `mise run test && mise run typecheck` green and a commit.

## Review Focus

- A single-model tier and existing explicit refs behave exactly as before; `resolveModel` still returns the first candidate.
- Classification is conservative: unknown/authentication/400 errors are environment (no retry); 408/425/429/5xx, transport and timeout phrases are retryable; model-not-found is fallback.
- Retry never duplicates output: any text/tool event before failure disables retry.
- Abort during backoff resolves `aborted`, not a retry or a failure.
- Model check ordering: missing model produces `run.failed` before `run.started` and no session is created.
- Caller-supplied `sessionID` gets exactly one attempt and no model switch beyond that attempt.
- Failed-attempt session removal is best-effort and never masks the original error.

---

### Task 1: Ordered tier lists

**Files:**
- Modify: `src/descriptors/model.ts`
- Test: `test/descriptors/model.test.ts`

**Interfaces:**
- Produces: `tierModelsSchema`, `TierModels`; `resolveModels(ref: ModelRef | undefined, policy: ModelPolicy): ConcreteModel[]`. `resolveModel` unchanged in signature.
- Consumes: nothing new.

- [ ] **Step 1: Add failing tests**

Append:
```ts
it("accepts an ordered list for a tier and resolves it in order", () => {
  const policy = defineModelPolicy({
    tiers: {
      fast: [
        { providerID: "p", modelID: "one" },
        { providerID: "p", modelID: "two" },
      ],
      balanced: { providerID: "p", modelID: "b" },
      powerful: { providerID: "p", modelID: "c" },
    },
    defaultTier: "fast",
  });
  expect(resolveModels(undefined, policy)).toEqual([
    { providerID: "p", modelID: "one" },
    { providerID: "p", modelID: "two" },
  ]);
  expect(resolveModel(undefined, policy)).toEqual({ providerID: "p", modelID: "one" });
});

it("rejects an empty tier list", () => {
  expect(() =>
    defineModelPolicy({
      tiers: { fast: [], balanced: { providerID: "p", modelID: "b" }, powerful: { providerID: "p", modelID: "c" } },
      defaultTier: "balanced",
    }),
  ).toThrowError(/Invalid model policy/);
});

it("resolves an explicit ref to one candidate", () => {
  expect(resolveModels({ providerID: "x", modelID: "y" }, policy)).toEqual([
    { providerID: "x", modelID: "y" },
  ]);
});
```
Import `resolveModels` alongside `resolveModel`.

- [ ] **Step 2: Run and verify failure**

Run: `pnpm exec vitest run test/descriptors/model.test.ts`
Expected: fail — `resolveModels` missing and arrays rejected.

- [ ] **Step 3: Implement**

In `src/descriptors/model.ts`:
```ts
export const tierModelsSchema = z.union([concreteModelSchema, z.array(concreteModelSchema).min(1)]);
export type TierModels = z.infer<typeof tierModelsSchema>;
```
Use `tierModelsSchema` for all three `tiers` fields. Add:
```ts
export function resolveModels(ref: ModelRef | undefined, policy: ModelPolicy): ConcreteModel[] {
  const selected = !ref ? policy.tiers[policy.defaultTier] : "tier" in ref ? policy.tiers[ref.tier] : ref;
  return (Array.isArray(selected) ? selected : [selected]).map((m) => ({
    providerID: m.providerID,
    modelID: m.modelID,
  }));
}
```
`resolveModel` returns `resolveModels(ref, policy)[0]!`.

- [ ] **Step 4: Run tests and commit**

Run: `mise run test && mise run typecheck`
```bash
git add src/descriptors/model.ts test/descriptors/model.test.ts
git commit -m "feat(model): allow ordered fallback lists per tier"
```

---

### Task 2: Error kinds, classifier and retry helpers

**Files:**
- Modify: `src/runtime/errors.ts`
- Create: `src/runtime/resilience.ts`
- Test: `test/runtime/errors.test.ts`, `test/runtime/resilience.test.ts` (new)

**Interfaces:**
- Produces: `FoundryErrorKind`, `FoundryError.kind`, code `MODEL_UNAVAILABLE`; `RetryConfig`, `DEFAULT_RETRY`, `resolveRetryConfig(input?): RetryConfig`, `retryDelayMs(config, failedAttempt): number`, `classifyRunError(value): FoundryError`.

- [ ] **Step 1: Add failing tests**

In `test/runtime/errors.test.ts`, add: default kind is `"environment"`; `kind: "retryable"` makes `retryable` true; `retryable: true` implies kind `"retryable"`; an explicit `kind` with `retryable:false` keeps `retryable:false`.

Create `test/runtime/resilience.test.ts` with a table:
```ts
const cases: Array<[string, unknown, FoundryErrorKind]> = [
  ["transport", Object.assign(new Error("boom"), { reason: "Transport" }), "retryable"],
  ["malformed", Object.assign(new Error("bad"), { reason: "MalformedResponse" }), "retryable"],
  ["408 detail", Object.assign(new Error("request failed"), { detail: "status 408" }), "retryable"],
  ["429 detail", Object.assign(new Error("request failed"), { detail: "429 Too Many Requests" }), "retryable"],
  ["503 detail", Object.assign(new Error("gateway"), { detail: "HTTP/1.1 503" }), "retryable"],
  ["timeout phrase", new Error("request timed out"), "retryable"],
  ["model missing", new Error("model gpt-404 not found for provider p"), "model_unavailable"],
  ["model unknown", new Error("unknown model: foo"), "model_unavailable"],
  ["401 detail", Object.assign(new Error("denied"), { detail: "401 unauthorized" }), "environment"],
  ["bad request", new Error("invalid request: temperature"), "environment"],
  ["abort", Object.assign(new Error("aborted"), { name: "AbortError" }), "environment"],
  ["unknown", "weird", "environment"],
];
```
For each: `classifyRunError` returns a `FoundryError` with `code: "RUN_FAILED"`, the kind, and preserves the cause. Add retry helpers:
```ts
expect(resolveRetryConfig()).toEqual({ attempts: 3, baseDelayMs: 250, maxDelayMs: 5000 });
expect(resolveRetryConfig({ attempts: 2, baseDelayMs: 10 })).toEqual({ attempts: 2, baseDelayMs: 10, maxDelayMs: 5000 });
expect(() => resolveRetryConfig({ attempts: 0 })).toThrowError(/Invalid retry config/);
expect(() => resolveRetryConfig({ baseDelayMs: -1 })).toThrowError(/Invalid retry config/);
expect(retryDelayMs({ attempts: 3, baseDelayMs: 100, maxDelayMs: 250 }, 1)).toBe(100);
expect(retryDelayMs({ attempts: 3, baseDelayMs: 100, maxDelayMs: 250 }, 2)).toBe(200);
expect(retryDelayMs({ attempts: 3, baseDelayMs: 100, maxDelayMs: 250 }, 3)).toBe(250);
```

- [ ] **Step 2: Run and verify failure**

Run: `pnpm exec vitest run test/runtime/errors.test.ts test/runtime/resilience.test.ts`
Expected: fail — `kind`, `resilience` module and helpers missing.

- [ ] **Step 3: Implement**

`src/runtime/errors.ts`: add `"MODEL_UNAVAILABLE"` to `FoundryErrorCode`; add
`export type FoundryErrorKind = "environment" | "retryable" | "model_unavailable";`;
add `kind?: FoundryErrorKind` to options and `readonly kind: FoundryErrorKind` to the class. Constructor:
```ts
this.kind = options.kind ?? (options.retryable ? "retryable" : "environment");
this.retryable = options.retryable ?? this.kind === "retryable";
```

`src/runtime/resilience.ts`:
```ts
export interface RetryConfig { attempts: number; baseDelayMs: number; maxDelayMs: number; }
export const DEFAULT_RETRY: RetryConfig = { attempts: 3, baseDelayMs: 250, maxDelayMs: 5000 };
export function resolveRetryConfig(input: Partial<RetryConfig> = {}): RetryConfig;
export function retryDelayMs(config: RetryConfig, failedAttempt: number): number;
export function classifyRunError(value: unknown): FoundryError;
```
Validation throws `FoundryError({ code: "INVALID_DESCRIPTOR", message: "Invalid retry config: ..." })` for non-integer `attempts < 1` or non-finite/negative delays.
`retryDelayMs` = `Math.min(baseDelayMs * 2 ** (failedAttempt - 1), maxDelayMs)`.
Classifier: return an existing `FoundryError` unchanged; reject `AbortError` as environment; build text from `message`, `detail`, and cause messages; use:
```ts
const MODEL = /\b(model|provider)\b[^\n]{0,80}\b(not found|unknown|unavailable|does not exist|no such)\b|\b404\b[^\n]{0,40}\bmodel\b|\bmodel\b[^\n]{0,40}\b404\b/i;
const RETRYABLE_REASON = new Set(["Transport", "MalformedResponse"]);
const RETRYABLE = /\b(408|425|429|5\d\d|timeout|timed out|rate limit|too many requests|temporarily unavailable|fetch failed|socket hang up|ECONNRESET|ETIMEDOUT|ENETUNREACH|EAI_AGAIN)\b/i;
```
Order: model check, then reason, then retryable text, else environment. Return
`new FoundryError({ code: "RUN_FAILED", kind, message: <original message>, cause: value })`.

- [ ] **Step 4: Run tests and commit**

Run: `mise run test && mise run typecheck`
```bash
git add src/runtime/errors.ts src/runtime/resilience.ts test/runtime/errors.test.ts test/runtime/resilience.test.ts
git commit -m "feat(runtime): classify failures and add retry helpers"
```

---

### Task 3: Host model listing and session removal

**Files:**
- Modify: `src/runtime/runtime.ts`
- Test: `test/runtime/runtime.test.ts`

**Interfaces:**
- Produces: `Host.models?: { list(input: { location: { directory: string } }): Promise<Array<{ providerID: string; modelID: string }>> }`; `Host.sessions.remove?: (input: { sessionID: string }) => Promise<unknown>`; exported `adaptEmbeddedToHost(host: EmbeddedLike): Host` and `EmbeddedLike` for testing.

- [ ] **Step 1: Add failing tests**

In `test/runtime/runtime.test.ts`, add a fake embedded host:
```ts
const embedded = {
  sessions: { create, prompt, switchAgent, switchModel, wait, remove: async () => ({}) },
  events: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
  model: { list: async () => ({ data: [{ providerID: "p", modelID: "m", id: "m" }] }) },
  close: async () => {},
};
const host = adaptEmbeddedToHost(embedded as never);
expect(await host.models?.list({ location: { directory: "/tmp" } })).toEqual([{ providerID: "p", modelID: "m" }]);
expect(host.sessions.remove).toBeTypeOf("function");
```
Also extend the existing client adapter test's fake with `model.list` and `session.remove`, and assert the adapted host exposes both and maps model data.

- [ ] **Step 2: Run and verify failure**

Run: `pnpm exec vitest run test/runtime/runtime.test.ts`
Expected: fail — `adaptEmbeddedToHost` missing, host lacks `models`.

- [ ] **Step 3: Implement**

Add optional `models` and `sessions.remove` to `Host`; add the same shapes to `ClientLike` (as required fields in the fake, optional on `Host`). Export:
```ts
export interface EmbeddedLike {
  sessions: Host["sessions"] & { remove?: Host["sessions"]["remove"] };
  events: Host["events"];
  model: { list(input: { location: { directory: string } }): Promise<{ data: Array<{ providerID: string; modelID: string }> }> };
  close(): Promise<void>;
}
export function adaptEmbeddedToHost(host: EmbeddedLike): Host;
```
`adaptEmbeddedToHost` maps `model.list` data to `{ providerID, modelID }` pairs and passes `sessions.remove` through when present. `createHost`'s embedded branch returns `adaptEmbeddedToHost(host as unknown as EmbeddedLike)`. `adaptClientToHost` adds:
```ts
models: { list: (input) => client.model.list(input).then((out) => out.data.map((m) => ({ providerID: m.providerID, modelID: m.modelID }))) },
sessions: { ...existing, remove: (input) => client.session.remove(input) },
```

- [ ] **Step 4: Run tests and commit**

Run: `mise run test && mise run typecheck`
```bash
git add src/runtime/runtime.ts test/runtime/runtime.test.ts
git commit -m "feat(runtime): expose model listing and session removal on the host"
```

---

### Task 4: First-run model check

**Files:**
- Modify: `src/config/config.ts`, `src/runtime/foundry.ts`
- Test: `test/runtime/foundry.test.ts`

**Interfaces:**
- Consumes: Task 3's `Host.models`; Task 1's tier lists; Task 2's `MODEL_UNAVAILABLE` code.
- Produces: `FoundryConfig.validateModels?: boolean`; preflight failures with `code: "MODEL_UNAVAILABLE"`, `details: { missing: string[] }` where each entry is `"<providerID>/<modelID>"`.

- [ ] **Step 1: Add failing tests**

Extend `fakeHost` with an optional `models` list and a call counter. Tests:
- policy model absent from `models.list` → `foundry.run` rejects with `code: "MODEL_UNAVAILABLE"` and details.missing containing `"anthropic/claude-sonnet-4"`; `prompt` was never called.
- complete list → run completes.
- explicit agent model missing → fails and names it (use `defineAgent({ ..., model: { providerID: "p", modelID: "missing" } })`).
- two runs in the same directory → `models.list` called once (cached).
- `validateModels: false` → list not called, run completes.
- `models.list` throws → the run proceeds (prompt called) and no cache is written (next run calls it again).
- `input.sessionID` supplied → check skipped.
- `details.missing` for a fake policy lists every missing model.

- [ ] **Step 2: Run and verify failure**

Run: `pnpm exec vitest run test/runtime/foundry.test.ts`
Expected: fail — no check, missing code.

- [ ] **Step 3: Implement**

`FoundryConfig` gains `validateModels?: boolean`.
In `createFoundry`, compute `validateModels = config.validateModels ?? true`, keep a `Set<string>` of validated directories, and add a `checkModels(host, directory, descriptor)` helper that:
1. returns immediately when validation is disabled, `input.sessionID` is set, or `host.models` is absent;
2. collects concrete models from `resolveModels(undefined, plan.policy)` per tier (iterate `plan.policy.tiers`), plus the run descriptor's explicit `model` when it has `providerID`;
3. calls `host.models.list({ location: { directory } })`; on throw, returns without caching;
4. compares pairs; on missing, throws `new FoundryError({ code: "MODEL_UNAVAILABLE", kind: "environment", message: "Unknown model(s): ...", details: { missing } })`;
5. on success, adds the directory to the set.

Call it inside `stream` after `ensureHost()` and before session creation; on error yield `run.failed` and return (no `run.started`, no session).

- [ ] **Step 4: Run tests and commit**

Run: `mise run test && mise run typecheck`
```bash
git add src/config/config.ts src/runtime/foundry.ts test/runtime/foundry.test.ts
git commit -m "feat(runtime): check configured models before the first run"
```

---

### Task 5: Retry, fallback and `run.retrying`

**Files:**
- Modify: `src/runtime/events.ts`, `src/runtime/foundry.ts`
- Test: `test/runtime/foundry.test.ts`, `test/runtime/events.test.ts`

**Interfaces:**
- Consumes: `resolveModels`, `classifyRunError`, `resolveRetryConfig`, `retryDelayMs`, `sessions.remove`, `FoundryConfig.retry`.
- Produces: `FoundryConfig.retry`; `FoundryEvent` variant
  `{ type: "run.retrying"; runID: string; attempt: number; model: ConcreteModel; delayMs: number; error: FoundryError }`.

- [ ] **Step 1: Add failing tests**

`test/runtime/foundry.test.ts` with a scripted host (per-session prompt outcomes, a session counter, optional remove counter):
- transient failure before output then success: 2 sessions, `run.retrying` with `attempt: 2`, `delayMs` from config, completed result, `run.started` exactly once before the retry event.
- failure after a text delta: one session, no retry event, run fails.
- `input.sessionID` supplied and a transient failure: one attempt, no retry, no fallback, no remove.
- retries exhausted: `attempts` reached, failure message/kind preserved, `details.attempts` equals attempts.
- fallback: tier list `[a, b]`, model `a` throws model-unavailable, `b` succeeds; retry event names `b` with `delayMs: 0` and `attempt: 1`; two sessions.
- all models unavailable: final error code `MODEL_UNAVAILABLE` (or kind model_unavailable) and details list both models.
- prepare failure: `switchModel` throws environment → one attempt, no retry event, no sleep.
- abort during backoff: host fails retryably, abort after the first failure; stream ends with `run.completed` status `aborted` and no second session.
- failed-attempt session removed when `sessions.remove` exists (remove called for the failed session, not the successful one).

In `test/runtime/events.test.ts`, add a smoke assertion that a `run.retrying` event is representable/typed (or omit if the union needs nothing runtime).

Use `retry: { attempts: 3, baseDelayMs: 0, maxDelayMs: 0 }` in tests for speed.

- [ ] **Step 2: Run and verify failure**

Run: `pnpm exec vitest run test/runtime/foundry.test.ts`
Expected: fail — retries and event missing.

- [ ] **Step 3: Implement**

Add `retry?: Partial<RetryConfig>` to `FoundryConfig`. In `createFoundry`, `const retry = resolveRetryConfig(config.retry)` (once, at creation).

Refactor `stream` into:
- `prepare(model)` → `{ sessionID, created }` (create a session unless `input.sessionID`, switch agent/model); throws classified;
- `runAttempt(sessionID)` → async generator that prompts, subscribes, translates, and tracks `progress` (any `text.delta` or tool event) and `deltas`; on abort, yields nothing and reports aborted; on error, throws a classified `FoundryError` carrying `progress` out-of-band (e.g. an internal `{ error, progress }` result rather than throw, so the generator is easy to consume).

Outer loop exactly as spec §4.3:
- preparation: model-unavailable and another candidate → yield `run.retrying` (next model, `attempt: 1`, `delayMs: 0`) and continue; otherwise fail.
- emit `run.started` after the first successful preparation only.
- run failure: best-effort `sessions.remove` for a created session; if `input.sessionID` → fail; model-unavailable → next candidate with `attempt: 1`, delay 0; retryable and `attempt < retry.attempts` → `delay = retryDelayMs(retry, attempt)`, yield `run.retrying` (same model, `attempt: attempt + 1`), sleep with abort support, increment, continue; otherwise fail with `details: { attempts, models: models.map((m) => \`${m.providerID}/${m.modelID}\`) }`.
- abort during sleep → yield `run.completed` with status `aborted` and empty output (started may already be true).

Keep `run()` unchanged. Add JSDoc for `run.retrying` and `FoundryConfig.retry`.

- [ ] **Step 4: Run tests and commit**

Run: `mise run test && mise run typecheck`
```bash
git add src/runtime/events.ts src/config/config.ts src/runtime/foundry.ts test/runtime/foundry.test.ts test/runtime/events.test.ts
git commit -m "feat(runtime): retry transient failures and fall back across models"
```

---

### Task 6: Docs, API reference and roadmap

**Files:**
- Modify: `docs/guide/runtime.md`, `docs/guide/agents.md`
- Modify: `docs/roadmap.md`
- Regenerate: `docs/api` via `mise run docs`

- [ ] **Step 1: Update the runtime guide**

Add sections covering: ordered tier lists; the three error kinds and which failures retry; backoff defaults and `retry` config; the pre-output retry rule; caller-supplied sessions disabling retry/fallback; `run.retrying`; the first-run model check, `validateModels`, its skip-on-list-failure behaviour, and `MODEL_UNAVAILABLE`. Add `MODEL_UNAVAILABLE` to the errors table and `kind` to the `FoundryError` description.

- [ ] **Step 2: Update the agents guide**

Show a tier with an ordered list in the model-policy example and state that agents targeting a tier inherit the list order; explicit `{ providerID, modelID }` refs are checked too.

- [ ] **Step 3: Regenerate API docs and update the roadmap**

Run: `mise run docs`
Then edit `docs/roadmap.md`: remove H3 from `Now`; add to `Done`:
`- H3: Error classes, retry, model fallback and startup model check (#<PR>).`
Clear any dependency on H3 (check `F6`).

- [ ] **Step 4: Run all checks**

Run: `mise run test && mise run typecheck && mise run test-examples && mise run docs-check`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add docs/guide docs/api docs/roadmap.md
git commit -m "docs: document runtime resilience"
```

---

## Self-Review

**Spec coverage:** ordered lists → Task 1; kinds/classifier/backoff → Task 2; host listing/removal → Task 3; model check + `validateModels` → Task 4; retry/fallback/`run.retrying`/`retry` config/caller session → Task 5; docs + roadmap → Task 6. Compatibility (single tiers, bridge unchanged) → Task 1. Skip-on-list-failure and explicit agent overrides → Task 4.

**Placeholder scan:** No TBD/TODO. The PR number in the Done line is filled after the PR exists, as with H1/H2.

**Type consistency:** `ResolveModels` returns `ConcreteModel[]`; `classifyRunError` returns `FoundryError`; `Host.models` uses the same pair shape the model check consumes; `FoundryConfig.retry` is `Partial<RetryConfig>` resolved once.

**Review Focus coverage:** single-tier compatibility → Task 1 tests; conservative classification table → Task 2; no-dup-output and abort → Task 5; ordering/no-session on missing model → Task 4; caller session single attempt → Task 4/5; best-effort removal → Task 5.
