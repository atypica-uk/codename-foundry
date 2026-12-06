# ForEach Node and Project Workflow — Design

**Date:** 2026-12-06
**Status:** Proposed
**Roadmap items:** F9 (`forEach`), F10 (project workflow)
**Source:** feature discussion, 2026-12-06

---

## 1. Intent

Today a workflow is static: the steps are declared up front, and loops repeat a
fixed body until a condition holds. A goal that needs a runtime-sized list of
tasks has no first-class way to express “do this body once per task”.

This design adds two layers:

- **Core:** a `forEach` orchestration node that iterates a runtime list and runs
  a body per item, with isolated artifacts, per-item events, collected results
  and normal budget/usage accounting.
- **Reference:** a `project` workflow where a Planner decomposes a goal into
  tasks, `forEach` works each task through Engineer → Review → Verify → Fix, and
  a final review checks the integrated result.

The node is generic. “Tasks” and acceptance criteria stay in the reference
workflow, not the core runtime.

## 2. Core `forEach` node

```ts
interface ForEachDescriptor {
  type: "forEach";
  id: string;
  /** An artifact name or resolver returning the array to iterate. */
  items: string | ((ctx: WorkflowContext) => unknown);
  /** The collected result, in input order. */
  produces: ArtifactSpec;
  /** Body nodes; may include a loop, but not a parallel group or another forEach. */
  steps: ForEachStep[];
}
```

- `items` is resolved once before the body runs. A string names an artifact
  available at that point; a function receives the workflow context. The value
  must be an array; anything else fails the node with
  `ARTIFACT_VALIDATION_FAILED`.
- An empty array is valid: no body runs and `produces` is `[]`.
- `produces` is an array of item results, in input order:

```ts
interface ForEachItemResult {
  index: number;
  item: unknown;
  artifacts: Record<string, unknown>;
}
```

- Body artifacts are **isolated per item**. They are not merged into the parent
  artifact scope; the only output is the collected `produces` array. This
  prevents item 2 from overwriting item 1’s `code`/`review`.
- The body may read artifacts that existed before the node. A body artifact name
  must be unique within the body and must not collide with an outer artifact
  name or the node’s `produces.name` (no shadowing).
- Body nodes: `StepDescriptor`, `CommandDescriptor`, `VerifyDescriptor` and
  `LoopDescriptor`. A nested loop is allowed (it is the per-task review loop);
  `ParallelDescriptor` and nested `forEach` are rejected in v1.
- `capture` on a body step is rejected in v1 (the `<step>.repo` name would
  collide across items).
- Sequential only in v1. A `concurrency` field is not accepted; parallel items
  are a later change with explicit budget division.

## 3. Item context

`WorkflowContext` gains optional fields:

```ts
interface WorkflowContext {
  input: WorkflowInput;
  artifacts: Readonly<Record<string, unknown>>;
  /** The current forEach item; undefined outside a forEach body. */
  item?: unknown;
  /** The zero-based item index; undefined outside a forEach body. */
  index?: number;
  /** The total item count; undefined outside a forEach body. */
  total?: number;
}
```

Prompts and predicates inside the body read `ctx.item`, `ctx.index` and
`ctx.total`. This is backward-compatible: existing contexts leave them
undefined.

## 4. Events

The node emits:

```ts
| { type: "forEach.started"; workflowID: string; forEachID: string; items: number }
| { type: "forEach.item.started"; workflowID: string; forEachID: string; index: number; total: number }
| { type: "forEach.item.completed"; workflowID: string; forEachID: string; index: number; artifacts: number }
| { type: "forEach.item.failed"; workflowID: string; forEachID: string; index: number; error: WorkflowError }
| { type: "forEach.completed"; workflowID: string; forEachID: string; items: number; failed: number }
| { type: "forEach.failed"; workflowID: string; forEachID: string; index?: number; error: WorkflowError }
```

Body step, command, verify, loop and parallel events gain optional
`forEachID?: string` and `itemIndex?: number` tags so consumers can attribute
them. Existing events remain valid.

## 5. Validation

`defineWorkflow` rejects:

- a missing/empty `items` name or a non-function resolver;
- a missing/empty `produces.name`, a reserved name, or a duplicate artifact name;
- an empty body;
- `parallel` or nested `forEach` in the body;
- duplicate ids anywhere in the workflow (existing rule);
- body artifact names that shadow outer artifacts or the node’s `produces`;
- `capture` on a body step;
- a `concurrency` field (v1).

`streamWorkflow` re-validates a raw descriptor at entry, as it does today.

## 6. Failure, budgets and usage

- **Fail fast.** A body failure fails the node and the workflow. The failing
  item index is included in `forEach.failed`; already-completed item results are
  not returned as a partial artifact.
- **Budgets.** Each item runs sequentially under the workflow/step budget rules;
  no division is needed. The node itself does not add a budget dimension. When
  parallel items are added later, they follow the H13 division rules.
- **Usage.** Body step usage is added to the workflow once, as with any step;
  `forEach` does not double-count. The node has no separate usage record beyond
  the existing workflow aggregate.
- **Abort/deadline.** The run signal and duration deadline propagate to each
  body run; an abort stops the node and follows the existing abort path.

## 7. Reference project workflow

New agent: **Planner** (read-only, `powerful`, `read`/`grep`/`glob`). It turns a
goal and the repository into a structured task list:

```json
{
  "tasks": [
    {
      "id": "add-config-loader",
      "title": "Add the config loader",
      "description": "…",
      "acceptanceCriteria": ["…", "…"]
    }
  ]
}
```

The workflow:

1. **Planner** produces `plan` with a Zod-validated task list.
2. **forEach** over `plan.tasks`:
   - **Engineer** implements the task (`ctx.item`), producing `code`.
   - **Review → Verify → Fix** loop (max 3) reuses the factory’s review schema
     and verifier; the loop’s `until` checks the verified findings.
   - The item result collects `code`, `review`, `verification`.
3. **Integration review** (Reviewer, optionally Security) reads the collected
   task results and checks the combined change.
4. `project-results` is the `forEach` output; `integration-review` and its
   verification are workflow output.

Tasks are sequential and independent in v1. Dependencies, parallel task
execution, per-task budgets and resume are later work.

## 8. Non-goals

- A task graph with dependencies or topological ordering.
- Parallel item execution, concurrency limits or per-item budget division.
- Resume/persistence of a partially completed project (F5).
- Continue-on-error or retries per item (F6).
- Nested `forEach`, `parallel` inside a `forEach`, or repo capture per item.
- A core “task” or “project” type; tasks remain a reference-workflow concept.
- Replacing the existing factory workflow; `project` is a second reference.

## 9. Tests and docs

- Core: validation (items shape, body restrictions, shadowing, capture),
  empty items, one/many items, isolated artifacts, collected order, item
  context, body loop, failure/abort, events/tags, usage aggregation.
- Reference: Planner schema validation, `forEach` over tasks, per-task review
  loop, integration review, scripted Foundry coverage.
- Docs: `forEach` in control-flow/workflows guides, `project` in the agent
  library, README, roadmap; API reference regenerated.
- Gated integration: a small scripted project run (optional; no live model).

## 10. Rollout

1. Core `forEach` type, validation, execution, events, context fields.
2. Unit tests and docs for the node.
3. Planner agent, task schema, `project` workflow and runner.
4. Tests/docs for the reference workflow.
5. Release under the pre-1.0 patch policy (`0.2.1`), or a deliberate minor via
   `Release-As` if the team prefers a feature minor.

## 11. Open questions

- Collect all body artifacts per item (`artifacts: Record<string, unknown>`) or
  require a named result artifact? This design collects all; it is more useful
  and keeps the body flexible.
- Should `forEach` support a `when` predicate like steps? Not in v1; a skipped
  list can be represented by an empty items array.
- Should the reference workflow include the Security agent in the integration
  review? It can reuse the factory’s two-pool shape later; v1 keeps a single
  integration review to stay small.
