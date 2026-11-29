# Foundry Control Flow (Orchestration "D") — Design Spec

**Date:** 2026-11-29
**Status:** Approved (pending user review of written spec)
**Layer:** Orchestration extension (conditions + loops) on top of `@foundry/core`

## 1. Overview

The first increment of the orchestration "D" phase: **conditional steps** and
**loops** in the orchestration layer. Together they express the review-fix loop
(review → if blocking, fix → re-review until clean), which is the next natural
need now that linear workflows and the agent library exist.

It is an additive extension of `defineWorkflow` / `runWorkflow`. Existing linear
workflows keep working unchanged (plain steps omit the new fields).

## 2. Scope

### In scope (v1)

- `StepDescriptor.when?` — skip a step when the predicate is false.
- `LoopDescriptor` — a node with `until` + `maxIterations` that repeats a nested
  sequence of plain steps.
- Latest-wins artifacts (a loop body may re-produce an existing artifact name).
- New events: `step.skipped`, `loop.started`, `loop.iteration`, `loop.completed`.
- Validation for both node kinds.
- Update the reference factory workflow (`examples/factory.ts`) to use the review
  loop, and the reviewer agent to emit a gate marker.

### Non-goals (deferred)

- Parallel steps, DAGs, conditions on edges.
- Nested loops.
- Dynamic delegation / supervisor agents.
- Human-in-the-loop checkpoints.
- Run persistence/resumability; retries/continue-on-error policies.
- Declarative (markdown/JSON) control flow.

### Success criteria

- A workflow can express "review; if blocking, fix; re-review until clean (≤ N)"
  and run it end-to-end.
- Existing linear workflows (core and agent library) are unaffected — no changes to
  their descriptors.
- Descriptor validation catches malformed loops (bad `maxIterations`, missing
  `until`, empty body, nested loops, duplicate node ids).
- The control flow is unit-testable with a fake Foundry (no model).

## 3. Data Model

### Node union

`WorkflowDescriptor.steps` becomes `WorkflowNode[]`:

```ts
type WorkflowNode = StepDescriptor | LoopDescriptor;

interface StepDescriptor {
  id: string;
  agent: string;
  consumes?: string[];
  produces: ArtifactSpec;
  prompt: (ctx: WorkflowContext) => string;
  when?: (ctx: WorkflowContext) => boolean;   // NEW: skip when false
}

interface LoopDescriptor {
  type: "loop";                               // discriminator
  id: string;
  until: (ctx: WorkflowContext) => boolean;   // stop when true (checked after each iteration)
  maxIterations: number;                       // positive integer guard
  steps: StepDescriptor[];                     // plain steps only (no nesting)
}

interface WorkflowDescriptor {
  id: string;
  description?: string;
  steps: WorkflowNode[];
  output?: string | string[];
}
```

Existing steps omit `type`, so linear workflows are unchanged (backward
compatible). The runner distinguishes via `node.type === "loop"`.

### Predicate context

Shared by `prompt`, `when`, and `until`:

```ts
interface WorkflowContext {
  input: WorkflowInput;
  artifacts: Readonly<Record<string, unknown>>;  // latest values
}
type StepPromptContext = WorkflowContext;         // alias (keeps existing export)
```

### Events

Extended union (existing variants unchanged; step events gain optional loop
tagging):

```ts
type WorkflowEvent =
  | { type: "workflow.started";   workflowID: string; runID: string }
  | { type: "step.started";       workflowID: string; stepID: string; agentID: string; loopID?: string; iteration?: number }
  | { type: "step.event";         workflowID: string; stepID: string; event: FoundryEvent; loopID?: string; iteration?: number }
  | { type: "step.completed";     workflowID: string; stepID: string; artifact: { name: string; value: unknown }; loopID?: string; iteration?: number }
  | { type: "step.skipped";       workflowID: string; stepID: string; loopID?: string; iteration?: number }
  | { type: "step.failed";        workflowID: string; stepID: string; error: WorkflowError; loopID?: string; iteration?: number }
  | { type: "loop.started";       workflowID: string; loopID: string }
  | { type: "loop.iteration";     workflowID: string; loopID: string; iteration: number }
  | { type: "loop.completed";     workflowID: string; loopID: string; iterations: number; converged: boolean }
  | { type: "workflow.completed"; workflowID: string; result: WorkflowResult }
  | { type: "workflow.failed";    workflowID: string; error: WorkflowError };
```

### Result

`WorkflowResult` gains a summary of loops so `runWorkflow` callers can see
convergence:

```ts
interface WorkflowResult {
  workflowID: string;
  status: "completed" | "aborted";
  artifacts: Record<string, unknown>;
  output: unknown;
  loops?: Record<string, { iterations: number; converged: boolean }>;  // NEW
}
```

Notes: step events carry optional `loopID`/`iteration` so iteration is observable;
`converged` is `until(ctx) === true` (hitting `maxIterations` yields
`converged: false`).

## 4. Execution Flow

`streamWorkflow(foundry, workflow, input)` walks `workflow.steps` in order. State:
`artifacts` (latest values) and `loops` (per-loop summary). Emits
`workflow.started` first, `workflow.completed` last.

### Step node

1. If `step.when` is present and returns false → emit `step.skipped`; continue to
   the next node.
2. Otherwise run exactly as today: emit `step.started` → nested `step.event`s →
   produce the artifact (latest-wins) → `step.completed`. On run failure →
   `step.failed` + `workflow.failed`.

### Loop node

1. Emit `loop.started`.
2. `iterations = 0`; repeat:
   - Emit `loop.iteration` with the 0-based index `iterations`.
   - Run each step in `loop.steps` **in order**, as above (honoring each step's
     `when`). Artifacts are written latest-wins; a step may re-produce `code` /
     `review`.
   - Increment `iterations`.
   - Evaluate `loop.until(ctx)`:
     - true → `converged = true`; stop.
     - false → if `iterations >= maxIterations` → `converged = false`; stop.
3. Emit `loop.completed` (`iterations`, `converged`); record
   `loops[loopID] = { iterations, converged }`.

Here `iterations` is the number of times the body ran (≥ 1), and `loop.iteration`
carries the 0-based index of each run. Because `until` is checked after the body,
the loop runs **at least once** (do-while).

### Abort

`input.signal` is threaded to every agent run. If a run reports `aborted`, the
workflow stops immediately and emits `workflow.completed` with `status: "aborted"`
(inside or outside a loop).

### Completion

`workflow.completed` carries the `WorkflowResult` — latest artifacts, resolved
`output`, and the `loops` summary.

### Statelessness

Unchanged: the runner holds no state between calls; each step reuses
`Foundry.stream`. The only added state is the per-run loop counters.

## 5. Validation Rules

`defineWorkflow` walks the node list and validates:

### Structural

1. Workflow `id` non-empty; `steps` non-empty.
2. Every node `id` is **globally unique** (steps and loops share one id namespace).
3. A loop has: `until` a function, `maxIterations` a positive integer (≥ 1), and a
   non-empty `steps[]` of plain steps (no nested loops).
4. Every step has: non-empty `agent`, a `prompt` function, a non-empty
   `produces.name`; `when`, if present, is a function.

### Artifacts (latest-wins, scope-aware)

5. Artifact names are **unique within a scope** — the top-level steps, and
   separately each loop body. (No two sibling steps produce the same name.)
6. A loop-body step **may shadow** an artifact produced outside the loop
   (re-producing `code` / `review` is the point).
7. `consumes` — every name must be "visible" when the step runs: produced by an
   earlier top-level step, an earlier step in the same loop body, or any artifact
   known before the loop. Validation tracks a `known` set as it walks.
8. `output` — every referenced name is known after walking all nodes.

### Error contract

All validation failures throw `FoundryError` with code `INVALID_DESCRIPTOR`
(consistent with v1).

### Backward compatibility

A descriptor composed only of plain steps (no `type`, no `when`, no loops)
validates under the same rules as today — the top-level scope is just the whole
step list.

## 6. Testing Strategy

### Pure validation tests (`defineWorkflow`, no model)

- Loop: missing `until`, non-positive/non-integer `maxIterations`, empty `steps`,
  nested loops, duplicate node ids → `INVALID_DESCRIPTOR`.
- Conditions: non-function `when` rejected.
- Artifacts: sibling uniqueness enforced; a loop body **may** shadow an outer name;
  `consumes` must be visible (earlier sibling / body / outer); `output` names must
  be known.
- Backward compat: a plain linear workflow validates unchanged.

### Runner tests with a fake `Foundry` (deterministic, no model)

- Conditional step: `when` false → `step.skipped` emitted, no artifact produced;
  `when` true → runs normally.
- Loop: body runs, `until` true → `loop.completed { iterations, converged: true }`;
  `until` never true → stops at `maxIterations` with `converged: false` and the
  workflow **continues**.
- Latest-wins: an artifact updated inside the loop is what `prompt` / `when` /
  `until` see, and what remains afterward.
- Review-loop shape: `fix` runs only when the predicate says blocking.
- Events: `loop.started` → `loop.iteration` (0-based) → ... → `loop.completed`;
  step events carry `loopID` / `iteration`.
- Abort inside a loop → `workflow.completed { status: "aborted" }`.
- `WorkflowResult.loops` summary and `output` resolution with loop-produced
  artifacts.

### Integration test (opt-in, real model)

- Extend the factory workflow with the review loop and assert the workflow
  completes with `loops["review"].iterations >= 1`.

## 7. Reference Update

`examples/factory.ts` gains the review loop:

```ts
const hasBlocking = (review: unknown) =>
  !String(review ?? "").toUpperCase().includes("STATUS: CLEAN");

const factory = defineWorkflow({
  id: "factory",
  steps: [
    { id: "architect", agent: "architect", produces: { name: "plan" }, prompt: ({ input }) => input.prompt },
    { id: "engineer", agent: "engineer", consumes: ["plan"], produces: { name: "code" },
      prompt: ({ artifacts }) => `Implement this plan:\n\n${String(artifacts.plan)}` },
    {
      id: "review",
      type: "loop",
      maxIterations: 3,
      until: ({ artifacts }) => !hasBlocking(artifacts.review),
      steps: [
        { id: "review-code", agent: "reviewer", consumes: ["code"], produces: { name: "review" },
          prompt: ({ artifacts }) => `Review the code:\n\n${String(artifacts.code)}\n\nEnd your reply with a line: STATUS: CLEAN or STATUS: CHANGES_REQUESTED.` },
        { id: "fix", agent: "engineer", when: ({ artifacts }) => hasBlocking(artifacts.review),
          consumes: ["code", "review"], produces: { name: "code" },
          prompt: ({ artifacts }) => `Address this review and update the code:\n\n${String(artifacts.review)}` },
      ],
    },
  ],
  output: ["code", "review"],
});
```

`agents/reviewer.md` gets a line instructing it to end with the `STATUS:` marker.
This keeps the gate simple (text convention) rather than requiring structured
output.

## 8. Future Phases & Open Questions

### Deferred

- Parallel steps / DAGs.
- Nested loops.
- Dynamic delegation / supervisor agents.
- Human-in-the-loop checkpoints.
- Run persistence/resumability; retries/continue-on-error policies.
- Declarative authoring; pluggable artifact stores.

### Open questions (defaults chosen)

- **Gate mechanism** — v1 uses a text convention (`STATUS:` marker). A structured
  (Zod-schema) review artifact is the cleaner long-term option, but hits the
  "structured output acquisition" limitation; deferred.
- **`until` timing** — do-while (checked after each iteration), so the body always
  runs at least once. Chosen.
