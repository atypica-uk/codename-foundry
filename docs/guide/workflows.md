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
  budget?: Budget;
  capture?: RepoCapture[] | "all";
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
- `budget` — optional limits for this step's run, composed narrow-only with the
  remaining workflow budget. See [Budgets and usage](#budgets-and-usage).
- `capture` — opt in to a `<step.id>.repo` artifact; see
  [Repo-state artifacts](#repo-state-artifacts).

`WorkflowContext` is `{ input: WorkflowInput; artifacts: Readonly<Record<string, unknown>> }`,
where `WorkflowInput` is
`{ prompt, directory?, files?, signal?, capabilities?, budget? }`.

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

## Repo-state artifacts

A step can ask the harness to record what changed in the repository, not just
what the model said:

```ts
{
  id: "build",
  agent: "engineer",
  capture: "all",                    // or ["head", "tree", "status", "diff"]
  produces: { name: "change" },
  prompt: () => "Implement the fix.",
}
```

`StepDescriptor.capture` is opt-in and accepts `"all"` or a non-empty,
duplicate-free subset of `"head"`, `"tree"`, `"status"` and `"diff"`. After the
step's run succeeds, the state is captured inside the same isolated container
and stored as the `<step.id>.repo` artifact, a
[`RepoState`](../api/interfaces/RepoState.md):

- `dirty`, `status` and `changedFiles` are always present. Status is porcelain
  v1 against `HEAD`; `changedFiles` also lists non-ignored untracked files, and
  `"status"` in the selection is a readability alias that changes nothing.
- `head` and `tree` are present when requested, and omitted in an **unborn**
  repository (a fresh `git init` with no commit). `diff` is computed against the
  empty tree there, so `capture: "all"` still works.
- `diff` is `""` when there are no changes. A diff larger than about 1 MiB is
  cut off and `truncated` is `true`; the rest of the state is unaffected.

Capture records state only: it never creates, amends, squashes or fixes a
commit, and it does not hash the working tree by mutating the index.

The artifact is **reserved**: no step may `produces.name` equal any capturing
step's `<id>.repo` (including its own), a `consumes` entry for it is valid only
after the producing step, and `workflow.output` may name it:

```ts
const review = defineWorkflow({
  id: "build-and-review",
  output: ["change", "build.repo"],
  steps: [
    { id: "build", agent: "engineer", capture: "all", produces: { name: "change" }, prompt: build },
    {
      id: "audit",
      agent: "reviewer",
      consumes: ["change", "build.repo"],
      produces: { name: "review" },
      prompt: ({ artifacts }) => `Review this diff:\n${(artifacts["build.repo"] as RepoState).diff}`,
    },
  ],
});
```

Capture is **isolated mode only**. Embedded and client mode reject it with
`INVALID_DESCRIPTOR` at run time. The check runs before `when`, so a step that
would be skipped still fails instead of silently accepting an unsupported mode;
`streamWorkflow` also re-validates a raw descriptor at entry. Inside a `loop`,
place the capturing step last. Placed last, it runs after each iteration and
overwrites the artifact — a skipped final iteration leaves the previous
iteration's artifact in place. Capture is rejected on steps inside a `parallel`
node.

A capture failure — not a repository, a repository root other than the run
directory, a status or untracked-list cap, or a timeout — fails the step with
`REPO_STATE_FAILED` and stores no partial artifact. An aborted run is reported
as an abort, not as a capture failure. See [Runtime](runtime.md#repository-state-capture)
for the direct-run form.

> **Security:** a captured `status` and `diff` can contain secrets from tracked
> files, paths and configuration. Treat `<step>.repo` like the agent's output:
> it is part of the workflow result and can be sent to a later model call. It is
> also **best-effort, not tamper-evident** — the agent owns the workspace and can
> rewrite history or hide changes — so use it for review convenience, not as
> proof of what happened.

## Budgets and usage

A workflow can bound what its steps spend. `StepDescriptor.budget` limits one
step's run; `WorkflowInput.budget` limits the whole workflow. Both use the same
[`Budget`](runtime.md#budgets-and-usage) shape as a direct run
(`maxCost` USD, `maxTokens`, `maxTurns`, `maxDurationMs`):

```ts
const review = defineWorkflow({
  id: "bounded-review",
  steps: [
    {
      id: "review",
      agent: "reviewer",
      consumes: ["change"],
      produces: { name: "review" },
      budget: { maxTurns: 8 },
      prompt: ({ artifacts }) => `Review this change:\n${artifacts.change}`,
    },
  ],
});

const result = await runWorkflow(foundry, review, {
  prompt: "Review the change.",
  budget: { maxCost: 0.25, maxDurationMs: 300_000 },
});
console.log(result.usage);
```

- **Composition.** The run budget for a step is the minimum per dimension of its
  `budget` and the workflow's remaining budget. A step can narrow the workflow
  budget, never widen it. An invalid step budget fails `defineWorkflow`;
  `streamWorkflow` re-validates a raw descriptor and workflow budget before
  `workflow.started`.
- **Preflight.** The workflow checks the remaining budget after `when` and the
  existing capability, agent and unknown-agent checks, immediately before
  `step.started`. A skipped step neither consumes budget nor fails an exhausted
  workflow. If any defined remaining dimension is at or below zero, the step
  fails with `BUDGET_EXCEEDED` before it starts; `INVALID_DESCRIPTOR` keeps
  precedence over the budget check.
- **Hard stop.** Each step run is enforced by the runtime. If it trips, the run
  fails `BUDGET_EXCEEDED`, the step fails with the same code and the workflow
  fails. The runtime keeps partial output and workspace changes and does not
  retry. A caller `signal` abort still wins and reports an aborted run.
- **Loops.** The remainder is recomputed before every step, including each loop
  iteration. A step budget therefore applies **per invocation** and a loop
  multiplies it; declare a workflow budget for a total cap. See
  [Control flow](control-flow.md#budgets-across-control-flow).
- **Parallel.** A group computes the workflow remainder once at group start and
  gives every branch the same remaining budget. Branches cannot see each other's
  spend while running, so the group can overshoot by the runs already in flight;
  the results are summed after the group. This is best-effort, not a shared
  tracker (roadmap H13).
- **Aggregate.** `WorkflowResult.usage` is always populated: zeros with
  `reported: false` when nothing ran. Completed, aborted and failed steps all
  contribute exactly once through one accounting path. An aborted result includes
  the aborting step; a failed workflow carries the aggregate in the
  `workflow.failed` error as `details.usage`. A `step.failed` event has no
  top-level `usage`: read `step.failed.error.details.usage` when present. The
  aggregate's `durationMs` is workflow wall-clock, `model` is omitted,
  `reported` is the OR of the steps, and turns, attempts, tokens, cost and tool
  counts are summed.
- **Unreported usage.** If the host reports no usage (`reported: false`),
  positive token and cost limits cannot constrain that step; `maxCost: 0` still
  trips at zero recorded use, and turn and duration budgets still do. Subagent
  sessions in embedded/client mode are outside the primary session's budget.
  Budgets are operational guardrails, not a security boundary.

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
`artifact.captured`, `loop.*`, `parallel.*`, `workflow.completed`,
`workflow.failed`). An `artifact.captured` event for a repo artifact is emitted
before that step's `step.completed`.

## `WorkflowResult`

```ts
interface WorkflowResult {
  workflowID: string;
  status: "completed" | "aborted";
  artifacts: Record<string, unknown>;
  output: unknown;
  loops?: Record<string, { iterations: number; converged: boolean }>;
  usage?: RunUsage;
}
```

- `artifacts` — every artifact produced, by name.
- `output` — resolved from the descriptor's `output` field:
  - a `string` → the value of that artifact;
  - a `string[]` → an object mapping each name to its value;
  - omitted → the last-produced artifact's value.
- `loops` — one entry per loop node, with the number of iterations run and
  whether `until` was satisfied. Present only when the workflow contains loops.
- `usage` — the aggregate run usage for the workflow; always populated but
  optional in the type so existing result literals keep compiling. See
  [Budgets and usage](#budgets-and-usage).

`runWorkflow` throws the terminal `WorkflowError` when the workflow fails; on
abort it resolves with `status: "aborted"`.

## See also

- [API reference: `defineWorkflow`](../api/functions/defineWorkflow.md)
- [API reference: `runWorkflow`](../api/functions/runWorkflow.md)
- [API reference: `WorkflowResult`](../api/interfaces/WorkflowResult.md)
- [API reference: `WorkflowEvent`](../api/type-aliases/WorkflowEvent.md)
