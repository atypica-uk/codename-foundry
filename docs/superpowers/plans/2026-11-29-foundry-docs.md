# Foundry Documentation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add usage docs (guides + generated API reference + a slim README) with a local keep-updated mechanism.

**Architecture:** Hand-written guides in `docs/guide/`; TypeDoc generates `docs/api/` from the curated public entry (`src/index.ts`); examples are typechecked against the built package so snippets can't rot; `CONTRIBUTING.md` + a PR template make docs part of "done". No CI runners.

**Tech Stack:** TypeDoc + typedoc-plugin-markdown, TypeScript, mise, pnpm.

## Global Constraints

- Node ≥ 24; run tasks with `mise` (`mise run test`, `typecheck`, `build`, `docs`, `docs:check`, `test-examples`).
- **Comment rule (revised):** no comments in `src/` **except JSDoc on exported/public symbols**. Internals stay comment-free.
- No new runtime dependencies; `typedoc` and `typedoc-plugin-markdown` are devDependencies.
- Docs are rendered by GitHub from committed markdown (no site, no hosting).
- Examples import the built package (`../dist/index.js`) and the local `./render.ts`.
- Every task ends with a commit. Each task is delivered as its own PR (reviewed independently, merged by the controller).

---

### Task 1: Docs tooling + JSDoc on the public API

**Files:**
- Create: `typedoc.json`, `tsconfig.examples.json`, `docs/api/` (generated)
- Modify: `package.json` (devDependencies), `mise.toml` (tasks)
- Modify (JSDoc): `src/descriptors/agent.ts`, `src/descriptors/tool.ts`, `src/descriptors/model.ts`, `src/descriptors/permission.ts`, `src/config/config.ts`, `src/loader/loadAgents.ts`, `src/runtime/foundry.ts`, `src/runtime/errors.ts`, `src/runtime/events.ts`, `src/orchestration/workflow.ts`, `src/orchestration/run.ts`, `src/orchestration/errors.ts`, `src/orchestration/events.ts`, `src/orchestration/artifacts.ts`

**Interfaces:**
- Produces: `mise run docs` (generate), `mise run docs:check` (staleness), `mise run test-examples` (typecheck examples).

- [ ] **Step 1: Add dev dependencies**

Add to `package.json` `devDependencies`:

```json
    "typedoc": "^0.27.0",
    "typedoc-plugin-markdown": "^4.2.0",
```

Run: `mise run install`

- [ ] **Step 2: Create `typedoc.json`**

```json
{
  "entryPoints": ["src/index.ts"],
  "plugin": ["typedoc-plugin-markdown"],
  "out": "docs/api",
  "readme": "none",
  "githubPages": false,
  "hideGenerator": true
}
```

- [ ] **Step 3: Create `tsconfig.examples.json`**

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": {
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "types": ["node"]
  },
  "include": ["examples"]
}
```

- [ ] **Step 4: Add mise tasks**

Append to `mise.toml`:

```toml
[tasks.docs]
run = "pnpm exec typedoc"

[tasks.docs-check]
run = "pnpm exec typedoc && git diff --exit-code -- docs/api"

[tasks.test-examples]
run = "pnpm exec tsup && pnpm exec tsc -p tsconfig.examples.json"
```

- [ ] **Step 5: Add JSDoc to the public API**

Add a JSDoc block immediately above each exported declaration listed below (the "comment rule" now permits JSDoc on public symbols only). Use the text verbatim.

`src/descriptors/agent.ts`:
```ts
/** A declarative definition of an agent: identity, prompt, model, and capabilities. */
export interface AgentDescriptor { ... }

/** Validates and returns an `AgentDescriptor`; throws `FoundryError("INVALID_DESCRIPTOR")` on invalid input. */
export function defineAgent(input: unknown): AgentDescriptor { ... }
```

`src/descriptors/tool.ts`:
```ts
/** The model-visible result of a tool call. */
export interface ToolResult { ... }
/** Execution context passed to a tool: cancellation and progress reporting. */
export interface ToolContext { ... }
/** A foundation-authored tool: name, description, JSON-Schema input, and executor. */
export interface ToolDescriptor { ... }
/** Validates and returns a `ToolDescriptor`; throws `FoundryError("INVALID_DESCRIPTOR")` on invalid input. */
export function defineTool(input: ToolDescriptor): ToolDescriptor { ... }
```

`src/descriptors/model.ts`:
```ts
/** Provider-agnostic capability tiers. */
export type ModelTier = ...;
/** A model reference: a `tier` alias or an explicit `{ providerID, modelID }`. */
export type ModelRef = ...;
/** A resolved concrete model (`{ providerID, modelID }`). */
export interface ConcreteModel { ... }
/** Maps capability tiers to concrete models and sets the default tier. */
export interface ModelPolicy { ... }
/** Validates and returns a `ModelPolicy`; throws `FoundryError("INVALID_DESCRIPTOR")` on invalid input. */
export function defineModelPolicy(input: unknown): ModelPolicy { ... }
/** Resolves a `ModelRef` (or the policy default) to a concrete `{ providerID, modelID }`. */
export function resolveModel(ref: ModelRef | undefined, policy: ModelPolicy): ConcreteModel { ... }
```

`src/descriptors/permission.ts`:
```ts
/** A permission rule: an `action`/`resource` pattern with an `allow`/`deny`/`ask` effect. */
export interface PermissionRule { ... }
```

`src/config/config.ts`:
```ts
/** How the foundation connects to OpenCode: an embedded in-process host, or a client to an external server. */
export type RuntimeOptions = ...;
/** Agents as inline descriptors or a directory of markdown agents. */
export type AgentsConfig = ...;
/** The top-level configuration for `createFoundry`. */
export interface FoundryConfig { ... }
/** Returns a typed `FoundryConfig` unchanged. */
export function defineConfig(config: FoundryConfig): FoundryConfig { ... }
```

`src/loader/loadAgents.ts`:
```ts
/** Loads `*.md` agent files from a directory into validated `AgentDescriptor`s (sorted by id). */
export function loadAgents(dir: string): Promise<AgentDescriptor[]> { ... }
```

`src/runtime/foundry.ts`:
```ts
/** The runtime handle: run/stream agents over the configured catalog and model policy. */
export interface Foundry { ... }
/** Boots a `Foundry` from a config (host is started lazily on first run). */
export function createFoundry(config: FoundryConfig, internals?: FoundryInternals): Promise<Foundry> { ... }
```

`src/runtime/errors.ts`:
```ts
/** The set of normalized foundation error codes. */
export type FoundryErrorCode = ...;
/** Options for constructing a `FoundryError`. */
export interface FoundryErrorOptions { ... }
/** The single normalized error type thrown across the foundation. */
export class FoundryError extends Error { ... }
/** Narrows an unknown value to `FoundryError`. */
export function isFoundryError(value: unknown): value is FoundryError { ... }
```

`src/runtime/events.ts`:
```ts
/** A file attached to a run. */
export interface Attachment { ... }
/** Input to a single agent run. */
export interface RunInput { ... }
/** Terminal status of a run. */
export type RunStatus = ...;
/** Token/cost usage for a run. */
export interface RunUsage { ... }
/** The result of a single agent run. */
export interface RunResult { ... }
/** The canonical stream of run events (text deltas, tool activity, terminal result). */
export type FoundryEvent = ...;
```

`src/orchestration/workflow.ts`:
```ts
/** Input to a workflow run. */
export interface WorkflowInput { ... }
/** Context passed to step prompts and predicates: the workflow input and latest artifacts. */
export interface WorkflowContext { ... }
/** Alias of `WorkflowContext`. */
export type StepPromptContext = WorkflowContext;
/** A single agent step: consumes/produces artifacts, builds a prompt, optionally skipped by `when`. */
export interface StepDescriptor { ... }
/** A loop node: repeats its steps until `until` returns true (bounded by `maxIterations`). */
export interface LoopDescriptor { ... }
/** A parallel node: runs its branches concurrently and waits for all to settle. */
export interface ParallelDescriptor { ... }
/** A workflow node: a step, a loop, or a parallel group. */
export type WorkflowNode = ...;
/** A declarative workflow definition. */
export interface WorkflowDescriptor { ... }
/** Validates and returns a `WorkflowDescriptor`; throws `FoundryError("INVALID_DESCRIPTOR")` on invalid input. */
export function defineWorkflow(workflow: WorkflowDescriptor): WorkflowDescriptor { ... }
```

`src/orchestration/run.ts`:
```ts
/** Runs a workflow and resolves the final `WorkflowResult` (throws `WorkflowError` on failure). */
export function runWorkflow(foundry: Foundry, workflow: WorkflowDescriptor, input: WorkflowInput): Promise<WorkflowResult> { ... }
/** Streams a workflow's canonical events. */
export function streamWorkflow(foundry: Foundry, workflow: WorkflowDescriptor, input: WorkflowInput): AsyncIterable<WorkflowEvent> { ... }
```

`src/orchestration/errors.ts`:
```ts
/** A workflow error: a `FoundryError` carrying the failing `stepID` when known. */
export class WorkflowError extends FoundryError { ... }
```

`src/orchestration/events.ts`:
```ts
/** The result of a workflow run. */
export interface WorkflowResult { ... }
/** The canonical stream of workflow events (steps, loops, parallel groups, terminal result). */
export type WorkflowEvent = ...;
```

`src/orchestration/artifacts.ts`:
```ts
/** An artifact a step produces: a name and an optional Zod schema for structured output. */
export interface ArtifactSpec { ... }
```

- [ ] **Step 6: Generate the reference and verify**

Run: `mise run docs`
Expected: `docs/api/` is created with generated markdown.

Run: `mise run test-examples`
Expected: build succeeds, then `tsc` typechecks `examples/` with no errors.

Run: `mise run docs-check`
Expected: regenerates and `git diff --exit-code -- docs/api` exits 0 (no diff).

Run: `mise run test && mise run typecheck`
Expected: all pass (the JSDoc additions must not break anything).

- [ ] **Step 7: Commit**

```bash
git add package.json pnpm-lock.yaml typedoc.json tsconfig.examples.json mise.toml docs/api src
git commit -m "docs: add typedoc config, example typecheck, and public JSDoc"
```

---

### Task 2: Guides + README landing

**Files:**
- Create: `docs/guide/getting-started.md`, `docs/guide/agents.md`, `docs/guide/workflows.md`, `docs/guide/control-flow.md`, `docs/guide/runtime.md`, `docs/guide/agent-library.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: the public API (Task 1 JSDoc/reference) and `examples/`.
- Produces: the six guide pages and a landing README.

- [ ] **Step 1: Write `docs/guide/getting-started.md`**

Content requirements:
- Requirements: Node ≥ 24; install: `pnpm add @foundry/core @opencode/sdk`.
- Minimal agent (exact snippet):

```ts
import { createFoundry, defineAgent, defineModelPolicy } from "@foundry/core";

const modelPolicy = defineModelPolicy({
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "some/model" },
  },
  defaultTier: "balanced",
});

const agent = defineAgent({
  id: "assistant",
  description: "A helpful assistant",
  system: "You are a helpful assistant.",
  model: { tier: "balanced" },
  tools: ["read", "grep", "glob"],
});

const foundry = await createFoundry({ modelPolicy, agents: [agent] });
const result = await foundry.run("assistant", { prompt: "Say hello." });
console.log(result.output);
await foundry.close();
```

- Minimal workflow (exact snippet):

```ts
import { createFoundry, defineAgent, defineModelPolicy, defineWorkflow, runWorkflow } from "@foundry/core";

const modelPolicy = defineModelPolicy({
  tiers: {
    fast: { providerID: "openrouter", modelID: "some/model" },
    balanced: { providerID: "openrouter", modelID: "some/model" },
    powerful: { providerID: "openrouter", modelID: "some/model" },
  },
  defaultTier: "balanced",
});

const writer = defineAgent({ id: "writer", description: "Writes text", system: "Write the requested text." });
const reviewer = defineAgent({ id: "reviewer", description: "Reviews text", system: "Review the text and list issues." });

const workflow = defineWorkflow({
  id: "write-review",
  steps: [
    { id: "write", agent: "writer", produces: { name: "draft" }, prompt: ({ input }) => input.prompt },
    { id: "review", agent: "reviewer", consumes: ["draft"], produces: { name: "review" },
      prompt: ({ artifacts }) => `Review:\n\n${String(artifacts.draft)}` },
  ],
  output: "review",
});

const foundry = await createFoundry({ modelPolicy, agents: [writer, reviewer] });
const result = await runWorkflow(foundry, workflow, { prompt: "Write a haiku about the sea." });
console.log(result.output);
await foundry.close();
```

- Next links to the other guides.

- [ ] **Step 2: Write `docs/guide/agents.md`**

Content requirements:
- Field table for `defineAgent` (`id` regex `^[a-z0-9][a-z0-9-]*$`, `description`, `system`, `name?`, `model?`, `tools?`, `permissions?`, `mode?`, `temperature?`, `maxTokens?`, `metadata?`).
- Markdown authoring: a `.md` file with frontmatter (`id`, `description`, `model: { tier: powerful }`, `tools: [...]`) + body, loaded via `loadAgents("./agents")` and passed as `agents: "./agents"` to `createFoundry`.
- Model tiers vs explicit refs (`{ tier }` or `{ providerID, modelID }`), tied to a `ModelPolicy`.
- Tools: the real OpenCode tool names (`read`, `grep`, `glob`, `write`, `edit`, `shell`, `patch`, `webfetch`, `websearch`) — a per-agent allowlist that scopes which tools the agent can use.
- Permissions: defaults to allow-all when omitted; explicit rules `{ action, resource, effect }` to `allow`/`deny`/`ask`.
- Link to `docs/api`.

- [ ] **Step 3: Write `docs/guide/workflows.md`**

Content requirements:
- `defineWorkflow` shape: `{ id, description?, steps, output? }`.
- Steps: `{ id, agent, consumes?, produces: { name, schema? }, prompt, when? }`.
- Named artifacts; latest-wins semantics.
- `runWorkflow` (final result) vs `streamWorkflow` (event stream); show a streaming snippet:

```ts
for await (const event of streamWorkflow(foundry, workflow, { prompt: "…" })) {
  if (event.type === "text.delta") process.stdout.write(event.text);
}
```

- `WorkflowResult` (`status`, `artifacts`, `output`, `loops?`); `output` resolution (string / array / last artifact).
- Link to `docs/api`.

- [ ] **Step 4: Write `docs/guide/control-flow.md`**

Content requirements:
- Conditions: `when: (ctx) => boolean` skips a step (emits `step.skipped`).
- Loops: `{ type: "loop", id, until, maxIterations, steps }`; do-while; `converged` in `WorkflowResult.loops`.
- Parallel: `{ type: "parallel", id, steps }`; branches run concurrently, wait-all; distinct artifact names (no shadowing); branches read pre-group artifacts.
- The **review-panel pattern** (exact snippet):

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

- Link to `docs/api`.

- [ ] **Step 5: Write `docs/guide/runtime.md`**

Content requirements:
- Embedded host (default) vs client (deferred; `mode: "client"` throws `RUNTIME_BOOT_FAILED`).
- Providers: OpenAI / Anthropic / OpenRouter / Ollama — configured through OpenCode; select via the `ModelPolicy` provider IDs.
- Requires Node ≥ 24 (the SDK uses `await using`); provider auth via OpenCode (e.g. `OPENROUTER_API_KEY`).
- The canonical event stream (`FoundryEvent`) and error model (`FoundryError`, codes).
- Abort via `AbortSignal`.

- [ ] **Step 6: Write `docs/guide/agent-library.md`**

Content requirements:
- The reference factory: `agents/architect.md`, `agents/engineer.md`, `agents/reviewer.md`.
- `mise run factory -- <targetDir> "<idea>"`; `--verbose`/`FOUNDRY_VERBOSE=1` shows streamed text + `⚙` tool lines.
- The workflow: Architect → Engineer → (Review → Fix)* until the reviewer reports `STATUS: CLEAN` (≤ 3 iterations).
- Override provider/model with `FOUNDRY_PROVIDER`/`FOUNDRY_MODEL`; requires an OpenRouter key.

- [ ] **Step 7: Rewrite `README.md` as a landing page**

Keep it short: title + one-paragraph what/why; install; the getting-started minimal agent snippet; a bulleted link list:

```md
## Documentation

- [Getting started](docs/guide/getting-started.md)
- [Agents](docs/guide/agents.md)
- [Workflows](docs/guide/workflows.md)
- [Control flow](docs/guide/control-flow.md)
- [Runtime](docs/guide/runtime.md)
- [Agent library](docs/guide/agent-library.md)
- [API reference](docs/api/README.md)
```

Retain the "Development" section (mise tasks + integration-test note) at the bottom.

- [ ] **Step 8: Verify links and tasks**

Run: `mise run test && mise run typecheck`
Expected: pass.
Manually confirm every relative link in `README.md` and the guides points at an existing file (e.g. `ls docs/guide docs/api`).

- [ ] **Step 9: Commit**

```bash
git add docs/guide README.md
git commit -m "docs: add usage guides and slim the README to a landing page"
```

---

### Task 3: CONTRIBUTING + PR template

**Files:**
- Create: `CONTRIBUTING.md`, `.github/PULL_REQUEST_TEMPLATE.md`

**Interfaces:**
- Produces: the repo's contribution "definition of done".

- [ ] **Step 1: Create `CONTRIBUTING.md`**

Content requirements:
- Dev setup: `mise install`; the tasks (`mise run test`, `typecheck`, `build`, `test-examples`, `docs`, `docs-check`; opt-in `test-integration`, `factory`).
- **Definition of done** (a checklist): all of `mise run test`, `typecheck`, `build`, `test-examples`, `docs-check` pass; new/changed public API has JSDoc; affected `docs/guide/` pages updated.
- Comment rule: no comments in `src/` except JSDoc on exported/public symbols.
- PR flow: small PRs, squash-merge.

- [ ] **Step 2: Create `.github/PULL_REQUEST_TEMPLATE.md`**

```md
## Summary

<!-- What does this change and why? -->

## Checklist

- [ ] `mise run test` passes
- [ ] `mise run typecheck` passes
- [ ] `mise run build` passes
- [ ] `mise run test-examples` passes (if `examples/` changed)
- [ ] `mise run docs-check` passes (if the public API changed; run `mise run docs`)
- [ ] Public API additions/changes have JSDoc
- [ ] Affected `docs/guide/` pages updated
```

- [ ] **Step 3: Verify**

Run: `mise run docs-check` (regenerates; should be a no-op diff).
Expected: exit 0.

- [ ] **Step 4: Commit**

```bash
git add CONTRIBUTING.md .github/PULL_REQUEST_TEMPLATE.md
git commit -m "docs: add CONTRIBUTING and PR template"
```

---

## Self-Review

**Spec coverage:**
- Guides (6 pages) → Task 2.
- Generated API reference (`docs/api/`) → Task 1 (Step 5 JSDoc + Step 6 generate).
- README landing → Task 2 Step 7.
- JSDoc-on-public convention → Task 1 Step 5.
- Keep-updated mechanism (`docs`, `docs:check`, `test-examples`, CONTRIBUTING, PR template) → Task 1 Steps 1–4, Task 3.
- No CI/site → honored (no Actions, no site).

**Placeholder scan:** No `TBD`/`TODO`. The JSDoc and snippets are concrete; guide prose is specified by exact required content and code snippets (the prose itself is the deliverable).

**Type consistency:** Tasks reference the actual public surface (`defineAgent`, `createFoundry`, `defineWorkflow`, `runWorkflow`, `streamWorkflow`, `loadAgents`, `FoundryError`, etc.). The `helpers/tsconfig`/typedoc config match the package layout (`src/index.ts`, `examples/`, `docs/api`).
