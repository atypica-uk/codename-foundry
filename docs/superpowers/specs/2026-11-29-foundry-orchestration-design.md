# Foundry Orchestration — Design Spec

**Date:** 2026-11-29
**Status:** Approved (pending user review of written spec)
**Module:** `src/orchestration/` in `@foundry/core`

---

## 1. Overview

The orchestration layer composes single-agent runs into **linear workflows** using
**named, typed artifacts**. It builds directly on the foundation (`@foundry/core`):
a pure descriptor (`defineWorkflow`) plus runner functions (`runWorkflow` /
`streamWorkflow`) over the existing `Foundry` handle.

This is the "A" phase of orchestration — deterministic sequential workflows. The
later "D" phase (branching, parallelism, dynamic delegation) is out of scope here.

It is a new **module inside `@foundry/core`** (not a separate package), reusing
`Foundry`, `FoundryEvent`, `RunInput`/`RunResult`, and the agent catalog unchanged.
It can be promoted to `@foundry/orchestration` later without changing its public
surface.

---

## 2. Background & Decisions

| # | Decision | Choice |
|---|----------|--------|
| 1 | Orchestration model (v1) | **Sequential workflows with explicit handoffs** ("A" first, "D" later) |
| 2 | Data flow between steps | **Named artifacts** (run-scoped store) |
| 3 | Artifact values | **Typed** — `string` by default, optional Zod schema for structured artifacts |
| 4 | Control flow (v1) | **Strictly linear** — no branching/parallel/loops |
| 5 | Authoring | **Code only** (`defineWorkflow`) |
| 6 | Observability | **One unified event stream** — orchestration events wrap per-agent `FoundryEvent`s |
| 7 | Error handling | **Fail fast** — first failing step aborts with a `WorkflowError` |
| 8 | Internal architecture | **Pure descriptor + runner functions** |
| 9 | Placement | **`src/orchestration/` module in `@foundry/core`** |

---

## 3. Goals & Non-Goals

### Goals (v1)

- Declare a workflow in TypeScript: an ordered list of steps, each running one agent
  from the Foundry catalog.
- Named artifacts: steps declare what they `produce` (with an optional Zod schema)
  and may `consume` earlier artifacts; a run-scoped store holds values.
- One unified event stream: orchestration events wrap the per-agent `FoundryEvent`s,
  tagged with the step id.
- Fail-fast: the first failing step aborts the workflow with a `WorkflowError`
  carrying the step id and cause.
- Pure, testable descriptor; runner reuses `Foundry.run` / `Foundry.stream`.

### Non-Goals (v1 — deferred to the later "D" phase)

- Branching/conditions, loops, parallel steps, DAGs.
- Dynamic delegation / supervisor agents (agents-as-tools).
- Human-in-the-loop checkpoints/approvals.
- Persistent/resumable runs and a workflow registry.
- Declarative (markdown/JSON) workflow authoring.
- Retry / continue-on-error policies.
- Pluggable artifact stores.

### Success Criteria

- Define a 3-step workflow in code (illustratively producer → transformer → reviewer;
  the agent ids are consumer-defined); artifacts flow typed between steps; run it
  against a real model end-to-end.
- Descriptor is plain data → unit-testable without booting OpenCode.
- One `streamWorkflow(...)` call renders the entire run (steps + nested agent events).
- Adding a step or artifact touches no runner code.

---

## 4. Data Model

All plain data / pure functions, in `src/orchestration/`. No `@opencode/*` imports.

### 4.1 Artifacts & steps

```ts
import type { ZodType } from "zod";

interface ArtifactSpec {
  name: string;
  schema?: ZodType;            // optional: validates structured output
}

interface StepPromptContext {
  input: WorkflowInput;                          // the workflow's initial input
  artifacts: Readonly<Record<string, unknown>>;  // the artifacts this step consumes
}

interface StepDescriptor {
  id: string;                  // unique within the workflow
  agent: string;               // agent id in the Foundry catalog
  consumes?: string[];         // artifact names made available to `prompt`
  produces: ArtifactSpec;      // the artifact this step emits
  prompt: (ctx: StepPromptContext) => string;   // builds the agent prompt
}
```

An artifact's value is the step's `RunResult.output` (`string`), or — when `schema`
is set — the output parsed as JSON and validated against `schema`. The `prompt` is a
**typed function** (not a string template) so consumed artifacts are statically
checkable.

### 4.2 Workflow descriptor & I/O

```ts
interface WorkflowDescriptor {
  id: string;
  description?: string;
  steps: StepDescriptor[];
  output?: string | string[];  // artifact name(s) exposed as the result; default = last step's
}

interface WorkflowInput {         // mirrors RunInput; defined in workflow.ts, re-exported via events.ts
  prompt: string;
  directory?: string;
  files?: Attachment[];
  signal?: AbortSignal;
}

interface WorkflowResult {
  workflowID: string;
  status: "completed" | "aborted" | "failed";
  artifacts: Record<string, unknown>;  // every produced artifact, by name
  output: unknown;                     // resolved from `WorkflowDescriptor.output`
  error?: WorkflowError;
}
```

`output` resolution: if `WorkflowDescriptor.output` is a **string**, `output` is that
artifact's value; if an **array**, `output` is an object `{ [name]: value }` of those
artifacts; if **omitted**, `output` is the last step's artifact value.

### 4.3 Unified event stream

```ts
type WorkflowEvent =
  | { type: "workflow.started";   workflowID: string; runID: string }
  | { type: "step.started";       workflowID: string; stepID: string; agentID: string }
  | { type: "step.event";         workflowID: string; stepID: string; event: FoundryEvent }
  | { type: "step.completed";     workflowID: string; stepID: string; artifact: { name: string; value: unknown } }
  | { type: "step.failed";        workflowID: string; stepID: string; error: WorkflowError }
  | { type: "workflow.completed"; workflowID: string; result: WorkflowResult }
  | { type: "workflow.failed";    workflowID: string; error: WorkflowError };
```

Per-agent events are **nested** under `step.event` (tagged with `stepID`) rather than
flattened — one stream, no type collisions.

### 4.4 Errors

```ts
class WorkflowError extends FoundryError {
  readonly stepID?: string;
}
```

A new public error code is added to `FoundryErrorCode`: `"ARTIFACT_VALIDATION_FAILED"`.

`defineWorkflow` performs **define-time validation**:
- step ids are unique;
- artifact names (`produces.name`) are unique;
- every `consumes` name is produced by an **earlier** step.

Agent-id existence is checked at run time (the catalog lives on the `Foundry`).

---

## 5. Execution Flow

### `streamWorkflow(foundry, workflow, input): AsyncIterable<WorkflowEvent>`

1. Generate a `runID`; emit `workflow.started`. Create an in-memory, run-scoped
   `artifacts` store.
2. For each step **in order**:
   1. Resolve `step.agent` against the Foundry catalog — unknown → `step.failed`
      (`UNKNOWN_AGENT`) then `workflow.failed`.
   2. Gather the artifacts named in `step.consumes` into a read-only map.
   3. Emit `step.started`.
   4. Build the prompt via `step.prompt({ input, artifacts })`.
   5. Run the agent with `foundry.stream(step.agent, { prompt, directory, files, signal })`;
      re-emit each `FoundryEvent` as `step.event`; retain the terminal `RunResult`.
   6. If the agent run failed → `step.failed` + `workflow.failed` (with the step id); stop.
   7. **Produce the artifact:** if `produces.schema` is set, `JSON.parse(output)` then
      validate against the schema; otherwise the value is the output string.
      Parse/validation failure → `step.failed` (`ARTIFACT_VALIDATION_FAILED`) +
      `workflow.failed`; stop.
   8. Store `artifacts[produces.name] = value`; emit `step.completed` with the artifact.
3. Resolve `output` (declared name(s), else the last step's artifact); emit
   `workflow.completed` with the `WorkflowResult`.

### Abort

`input.signal` is threaded to each agent run. On abort the current step's run reports
`aborted`; the loop stops and the workflow emits `workflow.completed` with
`status: "aborted"` (no error).

### `runWorkflow(...)`

A thin wrapper that drains `streamWorkflow` and resolves the final `WorkflowResult`
(throws the `WorkflowError` on failure).

### Statelessness & reuse

The runner holds no state between calls; every step reuses `Foundry.stream`, so agent
selection, model tiers, tool scoping, and event translation all come from the core
unchanged. The only orchestration-specific state is the per-run `artifacts` map.

---

## 6. Module Structure & Public API

```
src/orchestration/
├── artifacts.ts   # ArtifactSpec + parse/validate helpers (internal)
├── errors.ts      # WorkflowError (extends FoundryError)
├── events.ts      # WorkflowInput, WorkflowResult, WorkflowEvent
├── workflow.ts    # WorkflowDescriptor, StepDescriptor, StepPromptContext, defineWorkflow (+ validation)
├── run.ts         # runWorkflow, streamWorkflow
└── index.ts       # module barrel
```

`run.ts` consumes the core (`import type { Foundry, FoundryEvent } from "../runtime"`)
and calls `foundry.stream(...)`. It does **not** import `@opencode/*` — only
`src/bridge/**` and `src/runtime/**` may.

Public API added to `src/index.ts`:

```ts
export {
  defineWorkflow,
  type WorkflowDescriptor,
  type StepDescriptor,
  type StepPromptContext,
} from "./orchestration/workflow";
export { runWorkflow, streamWorkflow } from "./orchestration/run";
export { WorkflowError } from "./orchestration/errors";
export type { WorkflowInput, WorkflowResult, WorkflowEvent } from "./orchestration/events";
export type { ArtifactSpec } from "./orchestration/artifacts";
```

Internal (not exported): artifact parse/validate helpers, define-time validation
internals.

`defineWorkflow` is a validating identity function (like `defineAgent` / `defineTool`);
`runWorkflow` / `streamWorkflow` mirror the core's `run` / `stream`.

---

## 7. Testing Strategy

- **Pure unit tests** — `defineWorkflow` validation (duplicate step ids, duplicate
  artifact names, a `consumes` name not produced by an earlier step), and artifact
  parse/validate helpers (string passthrough; JSON+schema success; JSON parse error;
  schema mismatch). No OpenCode, no network.
- **Runner tests with a fake `Foundry`** — a stub whose `stream(agentID, input)` yields
  canned `FoundryEvent`s and a terminal `run.completed`. Deterministic coverage of:
  - event sequence (`workflow.started` → per-step `step.started`/`step.event`/
    `step.completed` → `workflow.completed`);
  - artifact wiring (a later step's prompt receives an earlier step's artifact);
  - typed artifact validation failure → `step.failed` + `workflow.failed`
    (`ARTIFACT_VALIDATION_FAILED`);
  - fail-fast on an agent run failure; unknown agent id;
  - abort → `status: "aborted"`;
  - `output` selection (declared name(s) vs. last artifact).
- **Integration test (opt-in, real OpenRouter)** — a small multi-step workflow (two
  agents that produce/consume an artifact) run through the real embedded host,
  asserting the artifacts flow and a `completed` `WorkflowResult`. Gated by
  `FOUNDRY_INTEGRATION=1` like the existing integration test.

TDD during implementation; the fake-`Foundry` runner tests are the primary correctness
gate since they don't depend on a live model.

---

## 8. Open Questions / Known Limitations

- **Structured output acquisition.** For a step with a `produces.schema`, we rely on
  the agent's prompt/system to emit JSON, then `JSON.parse` it. If a model wraps JSON
  in prose or a code fence, parsing fails and the step fails with
  `ARTIFACT_VALIDATION_FAILED`. v1 accepts this; a later enhancement could extract
  fenced JSON or use provider structured-output modes.
- **Parameter threading.** `directory`, `files`, and `signal` come from `WorkflowInput`
  and are passed to every step's agent run unchanged.

---

## 9. Future Phases (out of scope for this spec)

The later "D" phase, each getting its own spec → plan → implementation cycle:

1. Branching/conditions, loops, parallel steps, DAGs.
2. Dynamic delegation / supervisor agents (agents-as-tools).
3. Human-in-the-loop checkpoints/approvals.
4. Run persistence/resumability and a workflow registry.
5. Declarative workflow authoring; retry/continue-on-error policies; pluggable
   artifact stores.
