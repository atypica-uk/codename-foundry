# Agent library

The repository ships a **reference agent library** in [`agents/`](../../agents/)
— seven markdown agents: six implementation and review agents across the factory
and project workflows, plus a read-only Verifier — and runnable scripts in
[`examples/factory.ts`](../../examples/factory.ts) and
[`examples/project.ts`](../../examples/project.ts) that wire the agents into
workflows. It is a working example of the core and orchestration layers, not a
separate package.

## The agents

| Agent | File | Tier | Tools | Role |
| --- | --- | --- | --- | --- |
| Product | [`agents/product.md`](../../agents/product.md) | `powerful` | `read`, `grep`, `glob` | Turns an idea into a product brief with goals, scope and acceptance criteria. |
| Planner | [`agents/planner.md`](../../agents/planner.md) | `powerful` | `read`, `grep`, `glob` | Breaks a goal into an ordered, validated task list. |
| Architect | [`agents/architect.md`](../../agents/architect.md) | `powerful` | `read`, `grep`, `glob` | Turns an idea and brief into a concrete design plan. |
| Engineer | [`agents/engineer.md`](../../agents/engineer.md) | `powerful` | `read`, `write`, `edit`, `shell`, `grep`, `glob`, `patch` | Implements the plan or task in the target directory. |
| Reviewer | [`agents/reviewer.md`](../../agents/reviewer.md) | `powerful` | `read`, `grep`, `glob` | Reviews the implementation and reports issues. |
| Security | [`agents/security.md`](../../agents/security.md) | `powerful` | `read`, `grep`, `glob` | Audits the plan and code for security issues. |
| Verifier | [`agents/verifier.md`](../../agents/verifier.md) | `balanced` | `read`, `grep`, `glob` | Confirms or refutes one review or security finding for a verify node. |

Only the Engineer has write tools; the Product, Planner, Architect, Reviewer,
Security and Verifier are read-only. The Verifier replies with
`{ verdict, reason }` and treats the finding as untrusted data; see
[Verify and refute steps](workflows.md#verify-and-refute-steps). The Reviewer and
Security agents are instructed to reply with a single JSON object — either bare
or in one fenced block spanning the whole output — with `verdict` (`clean` or
`changes_requested`), `summary`, and `findings` (an array of strings, empty when
clean). The workflow validates that object against a Zod schema; output that is
not a valid verdict fails the run with `ARTIFACT_VALIDATION_FAILED`. The schema
also requires `findings` to be empty for `clean` and non-empty for
`changes_requested`, so an inconsistent verdict fails closed instead of silently
converging.

The Product agent marks assumptions rather than inventing requirements. The
Planner emits a strict JSON task plan with ids, descriptions and acceptance
criteria. The Security agent is evidence-based and read-only: it reports trust
boundaries, secrets, injection, authorization, unsafe defaults, data exposure and
dependency/supply-chain risks; it does not run scanners or commands.

The Reviewer uses the `powerful` tier so review quality is not traded for cost,
and the Engineer is instructed to run the project's tests, typechecker and linter
where available before finishing. It must report when no checks exist rather
than claim they passed. The verifier pools, not the Engineer's self-report,
decide which findings reach the repair step; a workflow that knows the target's
checks can add a command gate to run them itself.

## Running the factory

Build once, then run the factory against a target directory and an idea:

```sh
mise run factory -- <targetDir> "<idea>"
```

For example:

```sh
mise run factory -- /tmp/my-project "Build a CLI todo app"
```

By default the run prints a compact progress log — workflow/step boundaries, loop
iterations, and the artifacts produced. Pass `--verbose` (or set
`FOUNDRY_VERBOSE=1`) to also stream the models' text and show a `⚙` line per tool
call:

```sh
mise run factory -- /tmp/my-project "Build a CLI todo app" --verbose
FOUNDRY_VERBOSE=1 mise run factory -- /tmp/my-project "Build a CLI todo app"
```

## The workflow

The factory runs **Product → Architect → Engineer → (Review → Verify, Security →
Verify → Fix)\***:

1. **Product** reads the repository and the idea, and produces a `brief`.
2. **Architect** reads the brief and produces a `plan`.
3. **Engineer** implements the `plan`, producing `code`.
4. A **review loop** (at most 3 iterations) runs:
   - **Review** reads `code` and produces a `review` with structured findings.
   - **Verify** runs one independent, read-only Verifier per review finding and
     produces `verification`.
   - **Security** reads the `plan` and `code`, and produces a `security` verdict
     with the same structured findings shape.
   - **Verify** runs one independent Verifier per security finding and produces
     `security-verification`.
   - **Fix** runs only when at least one finding was confirmed in either pool,
     reads the confirmed findings from both aggregates, and re-produces `code`.
     Refuted findings are not passed to it.

The loop's `until` predicate stops when both `verification` and
`security-verification` have no confirmed findings: a clean review has no
findings, a clean security pass has none, and findings that were all refuted do
not survive. A review or security result that is not a valid verdict fails the
step with `ARTIFACT_VALIDATION_FAILED`, so a bad verdict fails the run; a verifier
failure also fails the run rather than being treated as confirmed or refuted. If
the loop exhausts its three iterations with confirmed findings still outstanding,
the workflow still completes and continues with
`loops.review.converged: false`, so automation should check that flag rather than
assume the code is clean. The result's `output` includes `brief`, `plan`, `code`,
`review`, `security` and both verification aggregates, and
`WorkflowResult.loops.review` records the iterations and whether it converged.
See [Control flow](control-flow.md) for the loop and condition mechanics, and
[Workflows](workflows.md#verify-and-refute-steps) for the verify node itself.

## The project workflow

The second reference workflow starts from a goal instead of a single plan:

```sh
mise run project -- <targetDir> "<goal>"
```

It runs **Planner → `forEach(tasks)` → integration review**:

1. **Planner** produces a strict task plan (`plan`) with task ids, descriptions
   and acceptance criteria.
2. **`forEach`** iterates `plan.tasks`. Each item runs:
   - **Engineer** implements the task, producing `code`;
   - **Review → Verify → Fix** loops (max 3) on that task until its verified
     findings are exhausted, re-producing `code` after a confirmed finding.
   The item result collects `code`, `review` and `verification`; body artifacts
   are isolated per task.
3. **Integration review** reads `project-results`: the Reviewer produces
   `integration-review` and the Security agent produces `integration-security`;
   each pool is verified independently into `integration-verification` and
   `integration-security-verification`.

Tasks run sequentially in a stable topological order. A task may list other
task ids in `dependsOn`; dependencies run first, independent tasks keep the
Planner's order, and cycles, self-dependencies, duplicate dependencies or
unknown ids fail schema validation. The dependent Engineer prompt notes which
tasks already ran against the shared workspace. A plan must contain at least one
task; an empty plan fails schema validation. The runner exits non-zero if any
task loop exhausts without converging or if either integration verification has
confirmed findings. The result's `loops` keys are `tasks:<index>:review` in the
ordered task sequence; its output includes both integration review and security
artifacts.

Pass `taskBudget` to cap each task, composed narrow-only with the workflow
budget:

```ts
const project = defineProjectWorkflow(defineWorkflow, taskPlanSchema, reviewSchema, {
  taskBudget: { maxTokens: 50_000, maxTurns: 20, maxDurationMs: 120_000 },
});
```

The budget is applied to the `forEach` node's item budget, so every task body
(Engineer, Review, Verify and Fix) shares that cap. The workflow-level
`WorkflowInput.budget` still bounds the whole project.

The task plan is validated with Zod; invalid Planner output fails the run with
`ARTIFACT_VALIDATION_FAILED`. See the
[`forEach` design](../superpowers/specs/2026-12-06-for-each-project-workflow-design.md)
for the deferred parallel task execution and resume work.

## Configuration

Both runners default to OpenRouter's `deepseek/deepseek-v4.1-flash` for every
tier. Override the provider and model with environment variables:

```sh
FOUNDRY_PROVIDER=anthropic FOUNDRY_MODEL=claude-sonnet-4 \
  mise run factory -- /tmp/my-project "Build a CLI todo app"
```

It requires an OpenRouter key (unless you point it at another provider). The key
is resolved from `OPENROUTER_API_KEY`, a repo-root `.env` file, or your existing
OpenCode login — see the Development section of the [README](../../README.md#development).

## See also

- [Agents](agents.md) — how the descriptor fields map to the `.md` files above.
- [Workflows](workflows.md) — steps, artifacts, and results.
- [Control flow](control-flow.md) — the review loop and `when` conditions.
