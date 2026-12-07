# Fallback and Executor Events Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a distinct `run.fallback` event, executor boot-step events with a public `Foundry.subscribeExecutor` subscription, and document the stable error-label set.

**Architecture:** `run.fallback` replaces the fallback use of `run.retrying` and flows through the existing run event/sink path. The isolated container set receives an optional event callback, emits started/completed/failed around each boot step, and `createFoundry` forwards those events to the plugin sink dispatcher and to public listeners. The executor instance ID moves onto `ResolvedIsolatedConfig` so events are attributable.

**Tech Stack:** TypeScript (ESM, strict), Vitest, mise.

**Spec:** `docs/superpowers/specs/2026-12-07-plugin-contract-design.md`; issue #134.

**Delivery:** four delivery tasks plus verification.

## Global Constraints

- `run.fallback` is `{ type: "run.fallback"; runID; from: ConcreteModel; to: ConcreteModel; error: FoundryError }`. Retries keep `run.retrying`; model fallback no longer emits `run.retrying`.
- Executor events are `ExecutorEvent` from the plugin contract: `executor.step.started|completed|failed` with `executorID`, `step` and `durationMs` (terminal events).
- Boot steps: `image`, `network`, `proxy`, `agent`, `readiness`, and `reap`. `control`/`models` remain reserved for finer readiness instrumentation.
- `Foundry.subscribeExecutor(listener)` returns an unsubscribe function. Listeners are live-only, cleared on `close()`, and their errors are swallowed so boot cannot fail from a listener.
- Executor events also reach plugin sinks with `scope: "executor"`.
- Existing event order guarantees are unchanged; the only type change is fallback.
- `FoundryErrorCode` and `FoundryErrorKind` are a stable, bounded label set; document that renaming/removing is breaking.
- No comments in `src/` beyond JSDoc. No new dependencies.
- Public API changes carry JSDoc and regenerated `docs/api`.

## Review Focus

- Fallback emits exactly one `run.fallback` with the failed and next models, before the next attempt, and never a `run.retrying` with `delayMs: 0`.
- A failed boot step emits `executor.step.failed` with a `FoundryError` and duration, and the boot still fails as before.
- A listener subscribed before the first run sees every boot step in order; a listener subscribed after boot sees no past events; a throwing listener cannot fail boot.
- Executor events reach plugin sinks and the public listener exactly once.
- `close()` clears listeners and no executor event arrives after close.

---

### Task 1: `run.fallback`

**Files:**
- Modify: `src/runtime/events.ts`, `src/runtime/foundry.ts`
- Test: `test/runtime/foundry.test.ts`
- Docs: `docs/guide/runtime.md`

**Interfaces:**
- Add `{ type: "run.fallback"; runID: string; from: ConcreteModel; to: ConcreteModel; error: FoundryError }` to `FoundryEvent`.
- At both model-fallback branches, yield `run.fallback` with the current model as `from` and `models[index + 1]` as `to`; keep retries on `run.retrying`.
- The sink wrapper needs no change; `run.fallback` is a `FoundryEvent`.

- [ ] **Step 1: Write failing tests** updating the two fallback tests and adding assertions for `from`, `to` and `error`; add a test that a retryable error still emits `run.retrying` with the backoff delay.
- [ ] **Step 2: Run** `mise run test -- test/runtime/foundry.test.ts`; expect failures.
- [ ] **Step 3: Implement** the event type and the two fallback branches.
- [ ] **Step 4: Run** the tests and typecheck.
- [ ] **Step 5: Update** the runtime guide event-stream and retry/fallback sections.
- [ ] **Step 6: Commit** `feat: add a distinct run.fallback event`.

---

### Task 2: Executor step instrumentation

**Files:**
- Modify: `src/runtime/isolated/config.ts`, `src/runtime/isolated/container.ts`, `src/runtime/isolated/executor.ts` if needed, `src/runtime/foundry.ts`
- Test: `test/runtime/isolated/container.test.ts`

**Interfaces:**
- `ResolvedIsolatedConfig.instanceID: string` (the random per-instance id already generated).
- `ContainerSetOptions.onEvent?: (event: ExecutorEvent) => void`.
- A local helper in `container.ts` wraps a boot step: emits `started`, runs, emits `completed` with duration, or `failed` with `normalizeError(error, "RUNTIME_BOOT_FAILED", ...)` and rethrows.
- Instrument `image`, `network`, `proxy` (start + liveness + socket), `agent`, and `readiness`. `reap` is emitted in `foundry.ts` around the best-effort reaper; a reaper failure emits `failed` but does not fail boot.
- `createExecutor` forwards `options.onEvent` to `startContainerSet`.

- [ ] **Step 1: Write failing tests** in `test/runtime/isolated/container.test.ts` with a fake runner: a successful boot emits started/completed for `image`, `network`, `proxy`, `agent`; a failing image/agent emits `failed` with a `FoundryError` and a non-negative duration; readiness failure emits `failed`.
- [ ] **Step 2: Run** `mise run test -- test/runtime/isolated/container.test.ts`; expect failures.
- [ ] **Step 3: Implement** `instanceID`, the event option and the step wrapper.
- [ ] **Step 4: Run** the tests and typecheck.
- [ ] **Step 5: Commit** `feat: emit isolated executor boot-step events`.

---

### Task 3: Public executor subscription

**Files:**
- Modify: `src/runtime/foundry.ts`, `src/index.ts`
- Test: `test/runtime/isolated/wiring.test.ts`, `test/runtime/foundry.test.ts`

**Interfaces:**
- `Foundry.subscribeExecutor(listener: (event: ExecutorEvent) => void): () => void`.
- `createFoundry` owns a listener set; `emitExecutorEvent` forwards to the plugin sink dispatcher and every listener, catching listener errors.
- `FoundryInternals.__createExecutor` accepts the optional `ContainerSetOptions` as a fourth argument so tests can capture `onEvent`.
- `close()` clears listeners before/with sink close; no event after close.
- Export `ExecutorEvent` already exists; ensure JSDoc on `subscribeExecutor`.

- [ ] **Step 1: Write failing tests** with a fake executor factory that captures `options.onEvent`: a subscriber registered before the first run receives every step; unsubscribe stops delivery; a throwing listener does not fail boot; a late subscriber sees no past events; plugin sinks receive the same executor events; `close()` clears the listener.
- [ ] **Step 2: Run** the tests; expect failures.
- [ ] **Step 3: Implement** the registry, forwarding, 4th internals argument, and close cleanup.
- [ ] **Step 4: Run** the tests and typecheck.
- [ ] **Step 5: Update** `docs/guide/runtime.md` and `docs/guide/plugins.md` with the subscription and executor sink scope.
- [ ] **Step 6: Commit** `feat: add a public executor event subscription`.

---

### Task 4: Stable error labels

**Files:**
- Modify: `src/runtime/errors.ts`, `docs/guide/runtime.md`

**Interfaces:**
- JSDoc on `FoundryErrorCode` and `FoundryErrorKind`: the set is stable and bounded for metrics labels; additions are minor changes, renaming/removing is breaking.
- Guide table/section states the same and points to the error codes.

- [ ] **Step 1: Update the JSDoc and guide.**
- [ ] **Step 2: Run** `mise run docs`, `git add docs/api`, `mise run docs-check`.
- [ ] **Step 3: Commit** `docs: document the stable error label set`.

---

### Task 5: Full verification

- [ ] **Step 1: Run** `mise run install && mise run test`.
- [ ] **Step 2: Run** `mise run typecheck && mise run build && mise run test-examples`.
- [ ] **Step 3: Run** `mise run pack-smoke && mise run docs-check`.
- [ ] **Step 4: Run** `git status --short`; only intended files and generated `docs/api` are present.
- [ ] **Step 5: Commit** any final fixes, or leave the branch clean for review.
