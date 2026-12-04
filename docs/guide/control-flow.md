# Control flow

A workflow's `steps` array is a list of **nodes**. A plain step runs an agent; a
`command` node runs a harness command gate; a `loop` node repeats a body of
steps; a `parallel` node runs branches concurrently. Nodes compose the common
orchestration patterns — review/fix loops, conditional steps, and review panels.

```ts
type WorkflowNode = StepDescriptor | CommandDescriptor | LoopDescriptor | ParallelDescriptor;
```

A command gate is a node the harness executes itself; its full shape and failure
rules are in [Workflows](workflows.md#harness-run-command-gates). This page
covers how command nodes compose with conditions, loops and events.

## Conditions: `when`

Any step or command node may carry a `when` predicate. It receives the same
`WorkflowContext` as `prompt` — the workflow `input` and the latest `artifacts` —
and returns a boolean. When it returns `false`, the node is **skipped**: the
runner emits a `step.skipped` (or `command.skipped`) event and produces no
artifact. When `true` (or absent), it runs normally.

```ts
{
  id: "fix",
  agent: "engineer",
  when: ({ artifacts }) => !isCleanVerdict(artifacts.review),
  consumes: ["code", "review"],
  produces: { name: "code" },
  prompt: ({ artifacts }) => `Address this review:\n\n${JSON.stringify(artifacts.review, null, 2)}`,
}
```

The reference factory gates on the structured verdict from
[`examples/review.ts`](../../examples/review.ts), and no gate should match
substrings of free text.

Conditions let one workflow branch without a separate orchestration primitive —
the fix step above only runs when the review is blocking.

## Loops

A loop node repeats a body of steps and command gates until a predicate is
satisfied:

```ts
interface LoopDescriptor {
  type: "loop";
  id: string;
  until: (ctx: WorkflowContext) => boolean;
  maxIterations: number;
  steps: LoopStep[];      // StepDescriptor | CommandDescriptor
}
```

- `until` is checked **after** each iteration (do-while), so the body always
  runs at least once.
- `maxIterations` is a positive-integer guard: if `until` never becomes true,
  the loop stops after this many iterations and the workflow **continues**.
- `steps` are plain steps or command gates only — no nested loops or parallel
  groups.

Artifacts written inside a loop are **latest-wins**, so a body step may
re-produce a name from an earlier iteration (or from before the loop) and later
steps see the newest value. Events are tagged with the loop id and a 0-based
iteration index (`loop.started`, `loop.iteration`, `loop.completed`, and
`loopID`/`iteration` on step and command events).

Convergence is reported on the result: `WorkflowResult.loops[loopID]` is
`{ iterations, converged }`, where `converged` is `true` iff `until` returned
true and `false` if the loop hit `maxIterations`. The review/fix loop in the
[agent library](agent-library.md) is the canonical example.

## Command gates in loops

A command gate is the harness's own verdict, so a repair loop uses the recorded
exit code rather than an agent's claim. Set `failOnError: false` on the command
or the first non-zero result fails the workflow before `until` is evaluated:

```ts
import type { CommandResult } from "@foundry/core";

{
  type: "loop",
  id: "repair",
  maxIterations: 3,
  until: ({ artifacts }) => (artifacts.test as CommandResult).exitCode === 0,
  steps: [
    {
      type: "command",
      id: "test",
      command: "npm",
      args: ["test"],
      produces: { name: "test" },
      failOnError: false,
    },
    {
      id: "fix",
      agent: "engineer",
      consumes: ["test"],
      produces: { name: "code" },
      when: ({ artifacts }) => (artifacts.test as CommandResult).exitCode !== 0,
      prompt: ({ artifacts }) =>
        `Tests failed:\n${(artifacts.test as CommandResult).stderr}\nFix the code.`,
    },
  ],
}
```

- `when` on a command is recomputed each iteration; a false predicate emits
  `command.skipped` and leaves the previous artifact in place.
- A tolerated non-zero result is latest-wins and tagged with
  `loopID`/`iteration`, so `until` sees the run from the iteration that just
  finished.
- A caller abort ends the workflow as aborted; a timeout, launch failure,
  invalid descriptor or schema mismatch fails it, regardless of `failOnError`.
  These end the workflow instead of feeding another iteration.

Command events are ordered and loop-tagged: `command.started` is followed by
exactly one of `command.completed`, `command.failed` or `command.skipped` —
unless the workflow aborts, in which case no terminal command event is emitted.
A terminal event precedes `loop.completed`; a fatal `command.failed` is followed
by `workflow.failed`, while an abort completes the workflow with status
`"aborted"` and emits no `command.failed` event.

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
- Command nodes are **not** allowed in a parallel group: a command may mutate the
  workspace, so gates stay sequential. See
  [Harness-run command gates](workflows.md#harness-run-command-gates).

The runner emits `parallel.started`, then the branches' step events tagged with
`parallelID` (interleaved in completion order), then
`parallel.completed { branches, failed }`. The runner waits for **all** branches
to settle before continuing; if any branch failed, the workflow then fails — each
failing branch has already emitted `step.failed`, and successful branches have
emitted `step.completed`.

## Budgets across control flow

Budgets follow the node structure; the full shape is in
[Workflows](workflows.md#budgets-and-usage).

- A step budget applies to each **invocation**. In a loop, the workflow
  recomputes its remaining budget before every step and iteration, so a
  `maxTurns: 5` step can spend five turns per iteration. A loop therefore
  multiplies a step budget; use `WorkflowInput.budget` for a total cap.
- Before each step starts (after `when`), the effective budget is the minimum of
  the step budget and the workflow remainder. An exhausted remainder fails the
  step with `BUDGET_EXCEEDED` before `step.started`; a skipped `when` step does
  not fail and produces no usage.
- A parallel group computes the workflow remainder **once** at group start and
  passes it to every branch. Branches cannot coordinate live spend, so the group
  can overshoot by the runs already in flight. Results are summed after the
  group. This is best-effort, not a strict shared tracker (roadmap H13).
- `WorkflowResult.usage` aggregates every completed, failed and aborted step
  once; an abort includes the aborting step. Turn, token, cost, attempts and
  tool counts are summed, `reported` is the OR of the steps, and the aggregate
  duration is workflow wall-clock. Command gates add no token, cost or turn
  usage, but their wall-clock time counts toward the workflow duration.

## Repository capture

A step that sets `capture` stores its repository state as the reserved
`<step.id>.repo` artifact. The runner emits an `artifact.captured` event with
that artifact **before** the step's `step.completed` event, so a stream consumer
can render the state before the step is reported done. The event has no
`parallelID` because capture is not allowed in a parallel group.

- **Loops.** A capturing body step captures after each executed iteration; the
  artifact is latest-wins and the last executed capture wins. Place the capturing
  step last in the body. A skipped final iteration does not clear or replace the
  artifact, so the previous iteration's state remains.
- **Parallel.** `defineWorkflow` rejects `capture` on a parallel node or branch,
  even when `when` would skip it. `streamWorkflow` re-validates a raw descriptor
  at entry, so a descriptor that bypassed `defineWorkflow` is rejected before any
  event is emitted rather than producing a partial run.

See [Repo-state artifacts](workflows.md#repo-state-artifacts) for the fields and
security notes.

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
