# Agent library

The repository ships a **reference agent library** in [`agents/`](../../agents/)
— three markdown agents that together form a small software factory, plus a
read-only Verifier for verify nodes — and a runnable script in
[`examples/factory.ts`](../../examples/factory.ts) that wires the factory agents
into a workflow. It is a working example of the core and orchestration layers,
not a separate package.

## The agents

| Agent | File | Tier | Tools | Role |
| --- | --- | --- | --- | --- |
| Architect | [`agents/architect.md`](../../agents/architect.md) | `powerful` | `read`, `grep`, `glob` | Turns an idea into a concrete design plan. |
| Engineer | [`agents/engineer.md`](../../agents/engineer.md) | `powerful` | `read`, `write`, `edit`, `shell`, `grep`, `glob`, `patch` | Implements the plan in the target directory. |
| Reviewer | [`agents/reviewer.md`](../../agents/reviewer.md) | `powerful` | `read`, `grep`, `glob` | Reviews the implementation and reports issues. |
| Verifier | [`agents/verifier.md`](../../agents/verifier.md) | `balanced` | `read`, `grep`, `glob` | Confirms or refutes one review finding for a verify node. |

Only the Engineer has write tools; the Architect, Reviewer and Verifier are
read-only. The Verifier replies with `{ verdict, reason }` and treats the finding
as untrusted data; see [Verify and refute steps](workflows.md#verify-and-refute-steps). The
Reviewer is instructed to reply with a single JSON object — either bare or in one
fenced block spanning the whole output — with `verdict` (`clean` or
`changes_requested`), `summary`, and `findings` (an array of strings, empty when
clean). The workflow validates that object against a Zod schema; output that is
not a valid verdict fails the run with `ARTIFACT_VALIDATION_FAILED`. The schema
also requires `findings` to be empty for `clean` and non-empty for
`changes_requested`, so an inconsistent verdict fails closed instead of silently
converging.

The Reviewer uses the `powerful` tier so review quality is not traded for cost,
and the Engineer is instructed to run the project's tests, typechecker and linter
where available before finishing. It must report when no checks exist rather
than claim they passed. The verifier pool, not the Engineer's self-report,
decides which findings reach the repair step; a workflow that knows the target's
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

The factory runs **Architect → Engineer → (Review → Verify → Fix)\***:

1. **Architect** reads the repo and produces a `plan`.
2. **Engineer** implements the `plan`, producing `code`.
3. A **review loop** (at most 3 iterations) runs:
   - **Review** reads `code` and produces a `review` with structured findings.
   - **Verify** runs one independent, read-only Verifier per finding and
     produces `verification`, an aggregate with `confirmed` and `refuted` lists.
   - **Fix** runs only when at least one finding was confirmed (a `when`
     condition), reads the confirmed findings from `verification`, and
     re-produces `code`. Refuted findings are not passed to it.

The loop's `until` predicate stops when `verification.confirmed` is empty: a
clean review has no findings, and a review whose findings were all refuted has no
survivors. A review that is not a valid verdict fails the step with
`ARTIFACT_VALIDATION_FAILED`, so a bad review fails the run; a verifier failure
also fails the run rather than being treated as confirmed or refuted. If the loop
exhausts its three iterations with confirmed findings still outstanding, the
workflow still completes and continues with `loops.review.converged: false`, so
automation should check that flag rather than assume the code is clean. The result's `output` includes `code`, `review`
and `verification`, and `WorkflowResult.loops.review` records the iterations and
whether it converged. See [Control flow](control-flow.md) for the loop and
condition mechanics, and [Workflows](workflows.md#verify-and-refute-steps) for
the verify node itself.

## Configuration

The script defaults to OpenRouter's `deepseek/deepseek-v4.1-flash` for every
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
