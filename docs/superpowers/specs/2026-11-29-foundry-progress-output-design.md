# Foundry Runner Progress Output — Design Spec

**Date:** 2026-11-29
**Status:** Approved (pending user review of written spec)
**Layer:** Reference runner (`examples/`) — no core API change

## 1. Overview

The reference factory runner (`examples/factory.ts`) currently calls `runWorkflow`,
which drains the event stream and prints nothing until the whole workflow finishes.
Against a real model that means minutes of silence, even though the target
directory is being populated. This spec adds **progress output** to the runner:
minimal state by default, detailed insight with verbose mode.

The runner switches from `runWorkflow` to `streamWorkflow` (which already emits
everything needed) and renders `WorkflowEvent`s. No core/public API changes.

## 2. Scope

### In scope

- `examples/factory.ts` streams and renders workflow events (minimal by default).
- A verbose mode (`--verbose`/`-v`, or `FOUNDRY_VERBOSE=1`) that adds streamed
  model text and tool activity.
- A pure, testable renderer (`examples/render.ts`) + unit tests.

### Non-goals

- A TUI/spinner library or any new dependency.
- A CLI/bin (that is the later "interfaces" layer).
- `--json` / machine-readable logs, log files.
- Changing the `mise run factory` task or its build step.

## 3. Output Spec

### Minimal (default)

The runner prints a short preamble (it has the target dir and idea), then renders
events:

```
target: /Users/luke/Projects/example
idea:   "Build a Sinatra scaffold"
▶ factory
→ architect (architect)
✓ architect → plan
→ engineer (engineer)
✓ engineer → code
↻ review
  · iteration 1
→ review-code (reviewer)
✓ review-code → review
→ fix (engineer)
✓ fix → code
  · iteration 2
→ review-code (reviewer)
✓ review-code → review
✓ review — 2 iterations, converged
✔ completed — artifacts: code, review
```

| event | output |
|---|---|
| `workflow.started` | `▶ <workflowID>` |
| `step.started` | `→ <stepID> (<agentID>)` (+ `[<loopID> #<n>]` inside a loop) |
| `step.completed` | `✓ <stepID> → <artifact>` |
| `step.skipped` | `· <stepID> (skipped)` |
| `loop.started` | `↻ <loopID>` |
| `loop.iteration` | `  · iteration <n>` (1-based display of the 0-based `iteration`) |
| `loop.completed` | `✓ <loopID> — <iterations> iteration(s), <converged ? "converged" : "not converged">` |
| `step.failed` | `✗ <stepID> failed: <message>` |
| `workflow.completed` | `✔ <status> — artifacts: <names>` |
| `workflow.failed` | `✗ workflow failed: <message>` |

### Verbose (`--verbose` / `-v` / `FOUNDRY_VERBOSE=1`)

Everything above, **plus** the nested `step.event`s:

- `text.delta` → written inline (no newline), so the model's output streams live.
- `tool.started` → `⚙ <tool>` (optionally with a compact input);
  `tool.completed` → `⚙ <tool> ✓`; `tool.failed` → `⚙ <tool> ✗`.
- Other `step.event` kinds (`run.started`, `run.completed`) are ignored.

When streaming text is interrupted by a line event, the renderer emits a newline
first so lines don't glue together.

### Symbols & color

Plain Unicode symbols as above. ANSI color only when `process.stdout.isTTY`
(green `✓`/`✔`, red `✗`, dim `·`/loop lines, cyan `→`); a no-op when piped. No
dependencies.

## 4. Implementation

### `examples/render.ts` (new)

- `describeEvent(event: WorkflowEvent, verbose: boolean): string | undefined` — a
  **pure** function returning the line to print for line-events (including
  `loop.iteration`), or `undefined` for inline events (`text.delta`) and ignored
  events (`run.started`/`run.completed`).
- `createRenderer(options: { verbose: boolean; write: (chunk: string) => void }): (event: WorkflowEvent) => void` — stateful glue: uses `describeEvent`, writes `text.delta` inline (setting a `streaming` flag), and emits a newline before a line when `streaming` was true.
- Imports only **types** from `../src/orchestration/events` (`import type { WorkflowEvent }`), so there is no runtime coupling to the built package.

### `examples/factory.ts`

1. Parse args: extract `--verbose`/`-v` from `process.argv.slice(2)`; the remainder is `<targetDir> "<idea>"`. `verbose = flag || process.env.FOUNDRY_VERBOSE === "1"`. Usage message updated to mention `--verbose`.
2. Replace `runWorkflow(...)` with `for await (const event of streamWorkflow(foundry, factory, { prompt: idea, directory: targetArg })) renderer(event)`.
3. Keep arg guard / `mkdir` / policy / `foundry.close()` in `finally`.

`examples/render.ts` is pure/formatting; `examples/factory.ts` wires it to stdout.

## 5. Testing

- **`test/render.test.ts`** — unit-tests the pure `describeEvent`:
  - `step.started` with and without loop context.
  - `step.completed`, `step.skipped`, `step.failed`.
  - `loop.started`, `loop.iteration` (1-based display), `loop.completed` (converged and not).
  - `workflow.completed` (status + artifact names) and `workflow.failed`.
  - verbose tool lines; non-verbose returns `undefined` for tool events.
  - `text.delta` returns `undefined` (rendered inline by the glue).
- Deterministic, no model. `createRenderer`'s glue is verified indirectly (the pure function carries the spec).
- End-to-end visibility confirmed by an opt-in `mise run factory` run.

## 6. Notes

- The runner still builds via `mise run factory` (tsup output unchanged).
- Colors are TTY-gated; CI/pipes get plain text.
- The renderer is a seed for the later CLI; extracting it to a package is deferred.
