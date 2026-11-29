# Foundry Agent Library — Design Spec

**Date:** 2026-11-29
**Status:** Approved (pending user review of written spec)
**Layer:** Agent library (first increment) on top of `@foundry/core` + orchestration

## 1. Overview

The first **agent library** for the software factory: three markdown-defined agents
(Architect, Engineer, Reviewer) plus a runnable **reference factory workflow** that
chains them. It lives at the repo root as content (`agents/`) plus a runnable script
(`examples/factory.ts`) — it is **not** part of the core package and adds no public API
to `@foundry/core`.

This is the "spine" of the factory: idea → design plan → implementation → review. It is
deliberately a strictly linear 3-step workflow; conditional/fix-loop behavior belongs to
the later orchestration "D" phase.

## 2. Scope

### In scope (v1)

- Three markdown agents in `agents/`: `architect.md`, `engineer.md`, `reviewer.md`.
- Least-privilege tool scoping per role, using the **real** OpenCode tool names
  (`read`, `grep`, `glob`, `write`, `edit`, `shell`, `patch`; note: there is no `bash`
  or `list` — the shell tool is `shell`).
- Provider-agnostic: agents target model **tiers**; the consumer supplies the
  `ModelPolicy`.
- A reference `factory` workflow (Architect → Engineer → Reviewer) that runs
  **agentically** against a target directory.
- A runnable `examples/factory.ts` + `mise run factory` task.
- Unit tests (markdown loading/validation) and an opt-in integration test (real model,
  temp dir).

### Non-goals (deferred)

- Product and Security agents (next spec).
- Orchestration "D" features (conditional/retry/parallel) — the factory is a strictly
  linear 3-step workflow for now.
- CLI/UI/API surface (interfaces layer).
- Publishing the agents as a package.
- Non-linear control flow (e.g., Engineer re-runs after review findings).
- Structured (Zod-schema) artifacts for the factory workflow.

### Success criteria

- `mise run factory -- <targetDir> "<idea>"` runs Architect → Engineer → Reviewer
  against `<targetDir>`, with the Engineer actually writing files and the Reviewer
  reading them.
- Agents are pure markdown, loadable via the existing `loadAgents`, and validated at
  load time.
- Tool scoping is enforced (Architect/Reviewer cannot write; Engineer can).
- Swapping providers needs only a `ModelPolicy` change — no agent edits.

## 3. Agents

Three markdown agents in `agents/`, each with frontmatter (id, description, model tier,
tools) and the system prompt as the body. Mode is omitted (OpenCode default). Tiers are
configurable; this is the initial assignment.

### `agents/architect.md`

```md
---
id: architect
description: Turns an idea into a concrete design plan
model: { tier: powerful }
tools: [read, grep, glob]
---

You are the Architect for a software project. Given an idea and the current
working directory, produce a concise, concrete design plan. Inspect the
repository with read/grep/glob when relevant. Your plan must include:
(1) the goal and success criteria, (2) the approach and key components,
(3) the files to create or change, and (4) an ordered implementation checklist.
Do not write or modify files. Output the plan as Markdown.
```

### `agents/engineer.md`

```md
---
id: engineer
description: Implements a design plan in the target directory
model: { tier: powerful }
tools: [read, write, edit, shell, grep, glob, patch]
---

You are the Engineer. Given a design plan, implement it in the current working
directory. Use the available tools to create and edit files, and run commands
(install dependencies, run tests) as needed. Follow the plan, keep changes
focused, and avoid unrelated changes. When finished, output a short summary of
what you changed and how you verified it.
```

### `agents/reviewer.md`

```md
---
id: reviewer
description: Reviews implemented code for correctness and quality
model: { tier: balanced }
tools: [read, grep, glob]
---

You are the Reviewer. Given the implemented changes in the current working
directory, review them for correctness, clarity, and risk. Inspect the code with
read/grep/glob. Report concrete issues and improvements as a prioritized list
(blocking vs. non-blocking), citing file and line where possible. Do not modify
files.
```

### Role/tool rationale

- **Architect** — read-only; designs from the idea + repo. Powerful tier (reasoning).
- **Engineer** — the only writer; has `shell` to install/run tests. Powerful tier
  (coding).
- **Reviewer** — read-only; audits the result. Balanced tier (cheaper; easy to bump to
  powerful).

Notes:
- The Engineer's output artifact is its **summary**; the real work is in files.
- The Reviewer is `balanced`; change to `powerful` if review quality matters more than
  cost.

## 4. Reference Factory Workflow

Defined in `examples/factory.ts`:

```ts
const factory = defineWorkflow({
  id: "factory",
  description: "Architect -> Engineer -> Reviewer",
  steps: [
    {
      id: "architect",
      agent: "architect",
      produces: { name: "plan" },
      prompt: ({ input }) => input.prompt,
    },
    {
      id: "engineer",
      agent: "engineer",
      consumes: ["plan"],
      produces: { name: "implementation" },
      prompt: ({ artifacts }) => `Implement this plan:\n\n${artifacts.plan}`,
    },
    {
      id: "reviewer",
      agent: "reviewer",
      consumes: ["implementation"],
      produces: { name: "review" },
      prompt: ({ artifacts }) =>
        `Review the implementation in this directory. Engineer's summary:\n\n${artifacts.implementation}`,
    },
  ],
  output: "review",
});
```

### Artifacts

All strings (no schema): `plan` (Markdown design), `implementation` (Engineer's summary;
the real work is in files), `review` (prioritized findings). `output: "review"`; the full
`WorkflowResult.artifacts` still carries all three.

### The script (`examples/factory.ts`)

1. Parse args: `factory <targetDir> "<idea>"` — **target directory required** (agentic
   writes; never defaults to the repo).
2. `loadAgents("agents")` → catalog. The script resolves `agents/` relative to the repo
   root (so it works regardless of the caller's cwd).
3. Build a `ModelPolicy` (defaults to OpenRouter `deepseek/deepseek-v4.1-flash` for all
   tiers; overridable via `FOUNDRY_PROVIDER`/`FOUNDRY_MODEL` env).
4. `createFoundry({ modelPolicy, agents })`.
5. `streamWorkflow(foundry, factory, { prompt: idea, directory: targetDir })` — print
   step boundaries and the final review; close on exit.

**`mise run factory -- <targetDir> "<idea>"`** builds and runs it.

**Safety:** writes only into the supplied target directory; the Reviewer/Architect are
read-only; the script refuses to run without a target dir.

## 5. Structure & Running

```
agents/
  architect.md
  engineer.md
  reviewer.md
examples/
  factory.ts          # reference workflow + runner (imports ../dist)
  run.ts              # existing smoke test (unchanged)
test/
  agents/agents.test.ts        # unit: load & validate the markdown agents
  integration/factory.test.ts  # opt-in: real model, temp dir
mise.toml             # + [tasks.factory]
README.md             # + "Agent library" section
```

### Running

- `mise run factory -- <targetDir> "<idea>"` — builds, then runs Architect → Engineer →
  Reviewer against `<targetDir>`.
- Needs `OPENROUTER_API_KEY` (from `.env`/env); the script's default policy is overridable
  via `FOUNDRY_PROVIDER`/`FOUNDRY_MODEL`.

### Consumption

The core package stays untouched; the agents are repo content loaded by `loadAgents`, and
the factory script is the reference consumer. No new public API.

## 6. Error Handling & Edge Cases

### Startup / loading

- Malformed markdown → `loadAgents` throws `FoundryError` (`INVALID_DESCRIPTOR`) at
  startup; the script prints it and exits non-zero.
- Missing/empty idea or missing target directory → the script prints usage and exits
  non-zero (no silent defaults; never writes into the repo).
- Invalid provider/model in the policy → the first agent run fails; the workflow emits
  `step.failed` + `workflow.failed`; the script reports which step failed and exits
  non-zero.

### During the run

- An agent run failure (model/tool error) fails the workflow fast; the script surfaces the
  failing step and its error message.
- Tool scoping is enforced by the core: an agent simply doesn't have tools outside its
  allowlist (no special error).
- Artifacts are plain strings (no schema), so there are no artifact-validation failures in
  this workflow.
- The Engineer's summary artifact may be empty or terse; the Reviewer still runs against
  the actual files.
- The Engineer may create no files (e.g., a trivial idea) — that's not an error; the review
  still runs.

### Shutdown

- The script closes the Foundry in a `finally` block; on `SIGINT` it aborts the run and
  closes cleanly.

### No partial-success semantics

The workflow is all-or-nothing — a completed result means all three steps succeeded;
otherwise it is a failure (with the failing step identified).

## 7. Testing

### Unit tests (`test/agents/agents.test.ts`, no model)

- `loadAgents("agents")` succeeds and returns exactly `architect`, `engineer`, `reviewer`.
- Each has the expected description, tier, and tool allowlist (least privilege).
- The Engineer is the only agent with write tools; Architect/Reviewer have none.
- Fails fast if a markdown file is malformed (via the existing loader validation).

### Integration test (`test/integration/factory.test.ts`, opt-in, `FOUNDRY_INTEGRATION=1`)

- Creates a temp directory and runs the `factory` workflow with an explicit idea that
  reliably requires a file, e.g. "Create a file named `hello.txt` containing the text
  `hello world`." This avoids the "Engineer may create no files" ambiguity.
- Asserts: the workflow completed with a `review` artifact, and `hello.txt` exists in the
  temp directory with the expected content.
- Gated/skipped like the existing integration tests; excluded from `mise run test`.

## 8. Future Phases & Open Questions

### Deferred to later specs

- **Product and Security agents** — the next agent-library increment.
- **Fix loop** — Reviewer findings → Engineer re-runs (conditional branching); the
  orchestration "D" phase.
- **Structured artifacts** — give `plan`/`review` Zod schemas for typed, validated
  artifacts.
- **Config file** — a `foundry.config.ts` for the policy + agent dir, instead of inline/env
  defaults.
- **CLI/UI** — the interfaces layer.
- **Publishing** — promote the agents to a package when distribution matters.
- **Agents-as-tools** — expose sub-agents (e.g., Reviewer as a tool) via the bridge.

### Non-blocking open questions (defaults chosen; easy to change)

- **Reviewer tier** — currently `balanced`; bump to `powerful` if review quality matters
  more than cost.
- **Engineer verification** — should the Engineer be instructed to run tests/lint when
  available? (v1: "as needed"; could be more prescriptive.)
- **Engineer summary** — its artifact is a summary; if a structured diff/change list is
  preferred, that's a later enhancement.
