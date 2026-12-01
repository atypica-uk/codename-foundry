# Control flow

A workflow's `steps` array is a list of **nodes**. A plain step runs an agent; a
`loop` node repeats a body of steps; a `parallel` node runs branches
concurrently. Nodes compose the common orchestration patterns — review/fix
loops, conditional steps, and review panels.

```ts
type WorkflowNode = StepDescriptor | LoopDescriptor | ParallelDescriptor;
```

## Conditions: `when`

Any step may carry a `when` predicate. It receives the same `WorkflowContext`
as `prompt` — the workflow `input` and the latest `artifacts` — and returns a
boolean. When it returns `false`, the step is **skipped**: the runner emits a
`step.skipped` event and produces no artifact. When `true` (or absent), the step
runs normally.

```ts
{
  id: "fix",
  agent: "engineer",
  when: ({ artifacts }) => !isCleanReview(artifacts.review),
  consumes: ["code", "review"],
  produces: { name: "code" },
  prompt: ({ artifacts }) => `Address this review:\n\n${String(artifacts.review)}`,
}
```

The reference factory's `isCleanReview` checks only the reviewer's final
`STATUS:` line (see [`examples/review.ts`](../../examples/review.ts)). Never gate
on a substring of free text: a prompt echo or a mid-text mention must not count
as a pass.

Conditions let one workflow branch without a separate orchestration primitive —
the fix step above only runs when the review is blocking.

## Loops

A loop node repeats a body of plain steps until a predicate is satisfied:

```ts
interface LoopDescriptor {
  type: "loop";
  id: string;
  until: (ctx: WorkflowContext) => boolean;
  maxIterations: number;
  steps: StepDescriptor[];
}
```

- `until` is checked **after** each iteration (do-while), so the body always
  runs at least once.
- `maxIterations` is a positive-integer guard: if `until` never becomes true,
  the loop stops after this many iterations and the workflow **continues**.
- `steps` are plain steps only — no nested loops or parallel groups.

Artifacts written inside a loop are **latest-wins**, so a body step may
re-produce a name from an earlier iteration (or from before the loop) and later
steps see the newest value. Events are tagged with the loop id and a 0-based
iteration index (`loop.started`, `loop.iteration`, `loop.completed`, and
`loopID`/`iteration` on step events).

Convergence is reported on the result: `WorkflowResult.loops[loopID]` is
`{ iterations, converged }`, where `converged` is `true` iff `until` returned
true and `false` if the loop hit `maxIterations`. The review/fix loop in the
[agent library](agent-library.md) is the canonical example.

## Parallel groups

A parallel node runs its branches concurrently and waits for all of them:

```ts
interface ParallelDescriptor {
  type: "parallel";
  id: string;
  steps: StepDescriptor[];
}
```

- Branches run **concurrently** (unbounded) and the workflow joins with
  **wait-all** semantics — every branch runs to completion before the group
  finishes, even if one fails.
- Each branch produces a **distinctly named** artifact. Parallel names must not
  shadow each other or any artifact produced before the group, since concurrent
  writes to one name would be ambiguous.
- Branches may consume artifacts produced **before** the group, but not each
  other's outputs (they run simultaneously; there is no ordering between them).

The runner emits `parallel.started`, then the branches' step events tagged with
`parallelID` (interleaved in completion order), then
`parallel.completed { branches, failed }`. The runner waits for **all** branches
to settle before continuing; if any branch failed, the workflow then fails — each
failing branch has already emitted `step.failed`, and successful branches have
emitted `step.completed`.

## The review-panel pattern

Combine a parallel group with a consolidating step to review one artifact from
several angles at once, then merge the findings:

```ts
steps: [
  { id: "panel", type: "parallel", steps: [
    { id: "review-0", agent: "reviewer", produces: { name: "findings-0" }, prompt: () => "Review for correctness." },
    { id: "review-1", agent: "reviewer", produces: { name: "findings-1" }, prompt: () => "Review for security." },
    { id: "review-2", agent: "reviewer", produces: { name: "findings-2" }, prompt: () => "Review for simplicity." },
  ]},
  { id: "consolidate", agent: "reviewer", consumes: ["findings-0", "findings-1", "findings-2"],
    produces: { name: "findings" }, prompt: ({ artifacts }) => `Merge and de-duplicate:\n…` },
]
```

The three `review-*` branches run at once and each writes its own artifact; the
`consolidate` step then consumes all three and produces the merged `findings`.

## See also

- [API reference: `LoopDescriptor`](../api/interfaces/LoopDescriptor.md)
- [API reference: `ParallelDescriptor`](../api/interfaces/ParallelDescriptor.md)
- [API reference: `WorkflowNode`](../api/type-aliases/WorkflowNode.md)
- [API reference: `StepDescriptor`](../api/interfaces/StepDescriptor.md)
