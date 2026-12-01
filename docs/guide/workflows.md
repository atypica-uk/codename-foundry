# Workflows

A **workflow** chains agents into a repeatable pipeline. Steps run in order, each
one producing a **named artifact** that later steps consume. Orchestration —
conditions, loops, parallel groups — builds on this same shape; see
[Control flow](control-flow.md) for those.

## `defineWorkflow`

```ts
interface WorkflowDescriptor {
  id: string;
  description?: string;
  steps: WorkflowNode[];
  output?: string | string[];
}
```

`defineWorkflow` validates the descriptor on construction (non-empty id and
steps, unique node ids, non-empty `produces.name`, and that every `consumes` name
is visible when the step runs, among others) and throws a `FoundryError` with
code `INVALID_DESCRIPTOR` on invalid input. A `WorkflowNode` is a step, a loop,
or a parallel group.

## Steps

A plain step is the building block:

```ts
interface StepDescriptor {
  id: string;
  agent: string;
  consumes?: string[];
  produces: { name: string; schema?: ZodType };
  prompt: (ctx: WorkflowContext) => string;
  when?: (ctx: WorkflowContext) => boolean;
}
```

- `id` — unique within the workflow; shown in events.
- `agent` — the id of an agent registered with the foundry.
- `consumes` — artifact names this step reads. The prompt receives them under
  `ctx.artifacts`.
- `produces` — the artifact this step writes. `schema`, when present, validates
  the run output (a `ZodType`) as structured JSON; see
  [Structured artifacts](#structured-artifacts).
- `prompt` — builds the prompt from `ctx.input` and `ctx.artifacts`.
- `when` — an optional predicate; returning `false` skips the step. See
  [Control flow](control-flow.md).

`WorkflowContext` is `{ input: WorkflowInput; artifacts: Readonly<Record<string, unknown>> }`,
where `WorkflowInput` is `{ prompt, directory?, files?, signal? }`.

## Artifacts

Artifacts are a flat, run-scoped map of names to values. The value a step
produces is its run's output string (or the parsed value when a `schema` is
given). Names are **latest-wins**: if a step (or a loop body) re-produces a name,
it overwrites the previous value for every later step to see. This is what makes
review/fix loops work — a loop can keep updating `code` until it converges.

Within a single scope no two sibling steps may produce the same name, so the
overwrite is always intentional (a loop-body shadow or a sequential re-produce),
never an accidental collision at the same level.

## Structured artifacts

When a step's `produces` declares a `schema`, the run output must be either raw
JSON or exactly one fenced block spanning the whole output. Prose around the
block, raw JSON followed by a fence, or multiple fences fail. Malformed output
fails the step with `ARTIFACT_VALIDATION_FAILED`: schema failures name the
failing field, while unparseable output reports that it is not valid JSON.

## Running a workflow

`runWorkflow` executes the workflow and resolves the final `WorkflowResult`,
discarding intermediate events:

```ts
import { runWorkflow } from "@foundry/core";

const result = await runWorkflow(foundry, workflow, { prompt: "Write a haiku about the sea." });
console.log(result.status);   // "completed" | "aborted"
console.log(result.output);   // resolved by the workflow's `output`
console.log(result.artifacts.review);
```

`streamWorkflow` runs the same workflow but yields the canonical `WorkflowEvent`
stream, so you can render live progress. Each step's agent events are wrapped in
a `step.event` whose `event` field is a `FoundryEvent`:

```ts
import { streamWorkflow } from "@foundry/core";

for await (const event of streamWorkflow(foundry, workflow, { prompt: "…" })) {
  if (event.type === "step.event" && event.event.type === "text.delta") {
    process.stdout.write(event.event.text);
  }
}
```

For a single agent run, `foundry.stream` yields `FoundryEvent`s directly, so
text deltas surface without the `step.event` wrapper:

```ts
for await (const event of foundry.stream("assistant", { prompt: "…" })) {
  if (event.type === "text.delta") process.stdout.write(event.text);
}
```

To watch step boundaries, switch on the workflow event variants
(`workflow.started`, `step.started`, `step.completed`, `step.skipped`,
`loop.*`, `parallel.*`, `workflow.completed`, `workflow.failed`).

## `WorkflowResult`

```ts
interface WorkflowResult {
  workflowID: string;
  status: "completed" | "aborted";
  artifacts: Record<string, unknown>;
  output: unknown;
  loops?: Record<string, { iterations: number; converged: boolean }>;
}
```

- `artifacts` — every artifact produced, by name.
- `output` — resolved from the descriptor's `output` field:
  - a `string` → the value of that artifact;
  - a `string[]` → an object mapping each name to its value;
  - omitted → the last-produced artifact's value.
- `loops` — one entry per loop node, with the number of iterations run and
  whether `until` was satisfied. Present only when the workflow contains loops.

`runWorkflow` throws the terminal `WorkflowError` when the workflow fails; on
abort it resolves with `status: "aborted"`.

## See also

- [API reference: `defineWorkflow`](../api/functions/defineWorkflow.md)
- [API reference: `runWorkflow`](../api/functions/runWorkflow.md)
- [API reference: `WorkflowResult`](../api/interfaces/WorkflowResult.md)
- [API reference: `WorkflowEvent`](../api/type-aliases/WorkflowEvent.md)
