# Agent library

The repository ships a **reference agent library** in [`agents/`](../../agents/)
— three markdown agents that together form a small software factory, plus a
read-only Verifier for verify nodes — and a runnable script in
[`examples/factory.ts`](../../examples/factory.ts) that wires the factory agents
into a workflow. It is a working example of the core and orchestration layers,
not a separate package.

## The agents

| Agent | File | Tools | Role |
| --- | --- | --- | --- |
| Architect | [`agents/architect.md`](../../agents/architect.md) | `read`, `grep`, `glob` | Turns an idea into a concrete design plan. |
| Engineer | [`agents/engineer.md`](../../agents/engineer.md) | `read`, `write`, `edit`, `shell`, `grep`, `glob`, `patch` | Implements the plan in the target directory. |
| Reviewer | [`agents/reviewer.md`](../../agents/reviewer.md) | `read`, `grep`, `glob` | Reviews the implementation and reports issues. |
| Verifier | [`agents/verifier.md`](../../agents/verifier.md) | `read`, `grep`, `glob` | Confirms or refutes one review finding for a verify node. |

Only the Engineer has write tools; the Architect, Reviewer and Verifier are
read-only. The Verifier replies with `{ verdict, reason }` and treats the finding
as untrusted data; see [Verify and refute steps](workflows.md#verify-and-refute-steps). The
Reviewer is instructed to reply with a single JSON object — either bare or in one
fenced block spanning the whole output — with `verdict` (`clean` or
`changes_requested`), `summary`, and `findings` (an array of strings, empty when
clean). The workflow validates that object against a Zod schema; output that is
not a valid verdict fails the run with `ARTIFACT_VALIDATION_FAILED`.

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

The factory runs **Architect → Engineer → (Review → Fix)\***:

1. **Architect** reads the repo and produces a `plan`.
2. **Engineer** implements the `plan`, producing `code`.
3. A **review loop** (at most 3 iterations) runs:
   - **Review** reads `code` and produces a `review`.
   - **Fix** runs only when the review is blocking (a `when` condition), reads
     `code` and `review`, and re-produces `code`.

The loop's `until` predicate stops as soon as the Reviewer's `verdict` is
`clean`; any other verdict is treated as blocking. A review that is not a valid
verdict fails the step with `ARTIFACT_VALIDATION_FAILED`, so a bad review fails
the run. If the loop exhausts its three iterations without a clean verdict, the
workflow still completes and continues with `loops.review.converged: false`, so
automation should check that flag rather than assume the code is clean.
The result's `output` includes both `code` and `review`, and
`WorkflowResult.loops.review` records the iterations and whether it converged.
See [Control flow](control-flow.md) for the loop and condition mechanics.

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
