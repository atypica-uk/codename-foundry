# Foundry Parallel Groups — Design Spec

**Date:** 2026-11-29
**Status:** Approved (pending user review of written spec)
**Layer:** Orchestration extension (parallel groups) on top of `@foundry/core`

## 1. Overview

A **parallel group** node: a set of branches (plain steps) run concurrently and the
workflow joins when all complete. It enables the review-panel pattern (Security +
Product + Reviewer concurrently, then a consolidating step) and map-style fan-out.

It is an additive extension of `defineWorkflow` / `runWorkflow`. Existing linear and
loop workflows keep working unchanged.

## 2. Scope

### In scope (v1)

- `ParallelDescriptor { type: "parallel"; id; steps: StepDescriptor[] }`;
  `WorkflowNode` becomes `StepDescriptor | LoopDescriptor | ParallelDescriptor`.
- Branches run concurrently (unbounded), **wait-all**; artifacts merged with distinct
  per-branch names.
- Branch conditions (`when`) honored; live interleaved events via an async queue.
- Events: `parallel.started`, `parallel.completed`; step events gain optional `parallelID`.
- Validation for the group.
- Tests, plus an opt-in integration test (review panel).

### Non-goals (deferred)

- General DAG (dependency-declared ordering).
- Nested parallel groups; parallel inside loops (and vice versa).
- Concurrency cap (`maxConcurrency`).
- Dynamic/variadic fan-out (runtime-determined branch count).
- Best-of-N / judge, retries, continue-on-error — these are workflow *patterns* built
  from this primitive, not primitives themselves.

### Success criteria

- A workflow can run N independent agents on one artifact concurrently and join their
  outputs.
- Branches that share a dependency (the same input) each receive it; branch outputs are
  all distinct in `result.artifacts`.
- Existing linear/loop workflows are unaffected.
- Deterministic, unit-testable with a fake Foundry (no model).

## 3. Data Model

### Node union

```ts
type WorkflowNode = StepDescriptor | LoopDescriptor | ParallelDescriptor;

interface ParallelDescriptor {
  type: "parallel";           // discriminator
  id: string;
  steps: StepDescriptor[];    // plain steps only (no nesting)
}
```

Existing steps omit `type`; loops use `type: "loop"`; parallel uses `type: "parallel"`.
Backward compatible for step/loop workflows.

### Events

Two new variants; step events gain optional `parallelID`:

```ts
type WorkflowEvent =
  | ...existing...
  | { type: "parallel.started";   workflowID: string; parallelID: string }
  | { type: "parallel.completed"; workflowID: string; parallelID: string; branches: number; failed: number };
```

Step events (`step.started` / `step.event` / `step.completed` / `step.skipped` /
`step.failed`) gain `parallelID?: string` alongside the existing `loopID?` /
`iteration?`. Inside a parallel group, `loopID`/`iteration` are absent and `parallelID`
is set.

### Result

No `WorkflowResult` change. `artifacts` already carries every branch output; on failure
the workflow fails (see §5), so a per-group summary adds little. Events carry the
branch/failure counts.

## 4. Validation Rules

Extends the existing scope-aware walk and reuses `validateStep` for each branch:

1. A parallel node has a non-empty `id`, globally unique among node ids.
2. `steps` is a non-empty array of **plain steps** (no `loop`/`parallel` inside — no
   nesting).
3. **No shadowing:** each branch's `produces.name` must be distinct from every other
   branch's *and* from any artifact already known before the group. (Unlike loops,
   parallel branches run concurrently, so re-producing an existing name would be an
   ambiguous concurrent write — disallowed.)
4. **Branch inputs are pre-group artifacts only:** a branch's `consumes` must be visible
   *before* the group. Branches cannot consume sibling branches' outputs (they run
   concurrently).
5. After the group, all branch `produces` names join the `known` set.

All failures throw `FoundryError` with code `INVALID_DESCRIPTOR`.

## 5. Execution Flow

Parallel node in `streamWorkflow`:

1. Emit `parallel.started`.
2. Create an async **event queue** (`createEventQueue()` — minimal push/drain/close).
3. Start each branch **concurrently** (declaration order) via `runBranch(step)`, which
   drives `executeStep(foundry, workflow, step, input, artifacts, tag)` with
   `tag = { parallelID }`, pushing each yielded event into the queue and returning the
   branch's `StepResult`. `runBranch` catches a thrown `prompt`/`when` and pushes a
   synthetic `step.failed`.
4. When all branches settle, `queue.close()`.
5. Drain the queue, **yielding events live** (interleaved across branches, each tagged
   with `parallelID`).
6. After the drain:
   - **Abort** (`input.signal.aborted` or any branch `aborted`) →
     `workflow.completed { status: "aborted" }` (no `parallel.completed`).
   - Otherwise emit `parallel.completed { branches, failed }` (branch/failure counts),
     then:
     - **Any branch failed** → `workflow.failed` with the first failure's error
       (branches already emitted their own `step.failed`).
     - **Else** → continue.

**Artifacts:** branches write to the shared `artifacts` map; names are validated
distinct (no concurrent-write ambiguity). Branch `consumes` read pre-group artifacts.
No latest-wins across branches.

**Concurrency model:** unbounded; `Promise.allSettled` over branches. JS's
single-threaded execution means the shared map needs no locking (distinct names).

**Tag generalization:** the runner's per-step tag becomes
`StepTag = { loopID?; iteration?; parallelID? }` (replacing the loop-only `LoopTag`), so
a step inside a loop carries `loopID`/`iteration` and a step inside a group carries
`parallelID`.

**Abort:** `input.signal` is threaded to every branch's `executeStep`; branches abort
cooperatively and the group finishes as `aborted`.

**Determinism:** branches start in declaration order; artifact keys are
declaration-ordered on success. The *stream* interleaves (order depends on timing),
which is expected for concurrency.

## 6. Testing

### Unit — validation (`test/orchestration/workflow.test.ts`)

- Accepts a valid parallel group.
- Rejects: bad/duplicate id; empty `steps`; nested loop/parallel inside; duplicate
  branch artifact names; a branch producing an already-known name (no shadowing); a
  branch consuming a sibling branch's output.
- Branches may consume pre-group artifacts.

### Unit — runner (`test/orchestration/run.test.ts`, fake Foundry)

- All branch artifacts present in `result.artifacts`; events include `parallel.started`,
  branch step events tagged `parallelID`, and `parallel.completed { branches: N, failed: 0 }`.
- **Wait-all:** one branch returns `run.failed` → all branches run, the failing branch
  emits `step.failed`, then `workflow.failed`; the successful branches' artifacts are
  still present.
- Conditional branch (`when` false) → `step.skipped`, no artifact.
- Abort → `workflow.completed { status: "aborted" }`.
- Interleaving is not asserted deterministically (order depends on timing) — assert the
  event *set* / counts.

### Unit — events (`test/orchestration/events.test.ts`)

- The `parallel.started` / `parallel.completed` variants and `parallelID` on step events.

### Integration (opt-in) (`test/integration/parallel.test.ts`)

- A **review panel**: run the `reviewer` agent on one artifact via three parallel
  branches with distinct prompts (correctness / security / simplicity), then assert
  `status: completed` and all three artifacts present. Gated by `integrationEnabled()`,
  excluded from the default suite.

## 7. Reference

The runnable `examples/factory.ts` is left as-is (the loop already exercises control
flow); the panel is demonstrated by the integration test. A dedicated panel example can
come later if wanted.

## 8. Future Phases & Open Questions

### Deferred

- General DAG (dependency-declared ordering).
- Nested parallel/loops; parallel × loop.
- Concurrency cap (`maxConcurrency`).
- Dynamic/variadic fan-out (`fanOut(count, stepFactory)`).
- Best-of-N / judge and continue-on-error — patterns built from this primitive.

### Open questions (defaults chosen)

- **Event ordering** — v1 interleaves concurrent branch events (live progress); a
  deterministic grouped ordering could be an option later.
- **Failure reporting** — v1 emits `workflow.failed` with the first failure's error
  after all branches settle; an aggregate (all failures) could come later.
