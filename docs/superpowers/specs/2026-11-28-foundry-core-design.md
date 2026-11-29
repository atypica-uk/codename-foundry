# Foundry Core — Design Spec

**Date:** 2026-11-28
**Status:** Approved (pending user review of written spec)
**Branch:** `spec/foundry-core-design`
**Working package name:** `@foundry/core`

---

## 1. Overview

`@foundry/core` is a TypeScript library providing the **fundamental primitives** for
defining and running LLM agents on top of the [OpenCode SDK](https://opencode.ai/docs/sdk/).

It is the shared core that the rest of the software factory (orchestration, agent
library, CLI/UI) will be built on, and is publishable as an npm package for others
to use directly. The guiding motivation is **one shared core so we don't repeat or
duplicate agent/model/tool wiring** across every agent we build.

This spec covers **only the foundation**. Later layers (multi-agent orchestration,
the agent library, interfaces, persistence/evals) each get their own spec → plan →
implementation cycle.

---

## 2. Background & Decisions

The project is a "software factory": a mixture of agents (Architect, Engineer,
Reviewer, Product, Security, …) that eventually collaborate. Before building any of
them, we build the shared foundation.

Decisions made during brainstorming:

| # | Decision | Choice |
|---|----------|--------|
| 1 | Positioning | Framework core, used internally and published for others — **shared core** |
| 2 | Language / runtime | **TypeScript / Node** |
| 3 | Runtime relationship | **OpenCode SDK is the only runtime**; no runtime abstraction (YAGNI) |
| 4 | Foundation scope (v1) | **Agent primitives only** (orchestration is a later layer) |
| 5 | Agent declaration | **Both** — typed code API as source of truth, plus a markdown loader |
| 6 | Tools | **Both** — pass through OpenCode/MCP tools, plus a registry for foundation-authored tools |
| 7 | Model selection | **Both** — tier alias (default) or explicit `{ providerID, modelID }` |
| 8 | Run interface | **Both** — streaming is primary; `run()` resolves to a final result |
| 9 | Package structure | **Single package**, internally modular for later extraction |
| 10 | Runtime connection | **Both** — auto-manage an embedded host by default, or connect to an external server |
| 11 | Internal architecture | **Approach 3** — pure descriptors + a thin runtime handle |
| 12 | Validation / JSON Schema | **Zod** |
| 13 | Config format | **TypeScript only** for v1 (`foundry.config.ts`) |

The recurring "both" answers (decisions 5–8 and 10) share one philosophy: **sane
provider-agnostic defaults with explicit escape hatches**, without prematurely
building abstractions we may never need.

---

## 3. Goals & Non-Goals

### Goals (v1)

- One canonical, typed way to define an agent and its capabilities.
- Provider-agnostic: agents target **tiers**, not vendors; works with any
  OpenCode-supported provider (OpenAI / Anthropic / OpenRouter / Ollama / …).
- Two authoring surfaces producing one model: code (`defineAgent`) **and**
  markdown/config files.
- Streaming-first execution, with a `run()` convenience that resolves to a final
  result.
- Pure, testable fundamentals; **exactly one seam** to the OpenCode runtime
  (a bridging plugin).
- Single npm package, internally modular so sub-packages can be extracted later.

### Non-Goals (v1 — deferred to later specs)

- Multi-agent orchestration, teams, handoffs.
- Persistence / run history, artifact store, evals.
- CLI and web UI.
- Abstracting the runtime — OpenCode SDK is the only one.
- Reimplementing provider HTTP clients — OpenCode owns provider connectivity.

### Success Criteria

- Define an agent in code *or* markdown, run it against local Ollama or a hosted
  provider via config only, stream tokens, and get a typed final result.
- Descriptors are plain data → unit-testable without booting OpenCode.
- Adding a new agent or tool touches no core code.

---

## 4. Architecture

### 4.1 Layering

Single package, modular folders. Only the **Bridge** and **Runtime** layers may
import `@opencode/*`; everything else is pure.

```
┌─────────────────────────────────────────────────────┐
│ Public API   defineAgent · defineTool · loadAgents   │
│              createFoundry · types                   │
├─────────────────────────────────────────────────────┤
│ Descriptors  pure data + validation (no SDK imports) │
├─────────────────────────────────────────────────────┤
│ Bridge       ONE OpenCode plugin: translates         │
│              descriptors → agent/tool/model/permission│
├─────────────────────────────────────────────────────┤
│ Runtime      Foundry handle: host lifecycle,         │
│              sessions, event translation             │
├─────────────────────────────────────────────────────┤
│ @opencode/sdk  (embedded host)  |  @opencode/client (external)
└─────────────────────────────────────────────────────┘
```

### 4.2 The bridge plugin

Registered via `OpenCode.create({ plugins: [bridge] })`. In a single `setup(ctx)` it
applies:

- `ctx.agent.transform` — one OpenCode agent per `AgentDescriptor`
  (`id`, `description`, `system`, `mode`, nested `model`). OpenCode's `Agent.Info`
  has no `tools` field, so tool selection is **not** set here.
- `ctx.tool.transform` — one OpenCode tool per custom `ToolDescriptor`.
- `ctx.model.transform` — **only** to set `model.default` from the `ModelPolicy`'s
  `defaultTier`. Each agent's own tier is resolved to a concrete `{ providerID, id }`
  and set inline on the agent (see above). We rely on OpenCode's existing provider
  catalog rather than re-registering providers (`ctx.provider.transform` is not used).
- `ctx.session.hook("context", …)` — **per-agent tool scoping.** The request hook
  event exposes `agent` and a mutable `tools` map; the bridge deletes every tool not
  in the current agent's `tools[]` allowlist. An agent that omits `tools` is left
  unrestricted (all tools available); an explicit empty list (`tools: []`) allows no
  tools.
- Permission rules flow through the agent's `permissions`. When an agent omits
  `permissions` (or supplies an empty list), the bridge defaults to a single
  allow-all rule (`{ action: "*", resource: "*", effect: "allow" }`). This is
  required for headless runs: OpenCode's fallback for an unmatched rule is
  `effect: "ask"`, which hangs with no one to answer. Tool availability is still
  scoped by the per-agent allowlist above; supply explicit `permissions` to
  restrict actions (deny/ask) further.

The bridge is the single, swappable seam to the runtime.

### 4.3 Execution flow — `stream(agent, input)`

1. Resolve: descriptor-or-id → `AgentDescriptor`; validate.
2. Resolve model: `ModelRef` → concrete `{ providerID, modelID }` via `ModelPolicy`.
3. Ensure host is booted (lazy, once per handle) with catalog + bridge installed.
4. `sessions.create({ location: { directory } })` (or reuse `input.sessionID`).
5. `switchAgent` / `switchModel` to our registered agent id + resolved model.
6. Emit `run.started`.
7. `sessions.prompt({ sessionID, text, files })`.
8. Subscribe `events.subscribe({ signal })` and translate SDK events → `FoundryEvent`
   (`text.delta`, `tool.*`, …), yielding them as they arrive.
9. **Completion:** race event consumption against `sessions.wait({ sessionID })` (the
   event stream is long-lived and does not end on its own). When `wait` resolves,
   stop consuming and assemble `RunResult` → emit `run.completed`. User abort
   (`input.signal`) → `run.completed` with `status: "aborted"`. Any error →
   `run.failed` + normalized `FoundryError`. Setup failures (host boot, session
   create, switches) are also normalized and surfaced as `run.failed`.

`run(agent, input)` is a thin wrapper that drains the stream and resolves to the
final `RunResult`.

### 4.4 Runtime options

```ts
type RuntimeOptions =
  | { mode: "embedded" }                                    // default: in-process host
  | { mode: "client"; baseURL: string; headers?: Record<string, string> };
```

**Client mode** connects to a separate OpenCode server via `@opencode/client`'s
`OpenCode.make({ baseUrl, headers })`. Because that client exposes a singular
`session`/`event` surface, `adaptClientToHost()` maps it onto the internal `Host`
(`sessions`/`events`). Note: in client mode the bridge plugin is **not** installed
locally — the remote server owns its own agents/tools, so the agent id passed to
`run()` must exist on that server.

---

## 5. Data Model

Everything below is **plain data or pure functions**. No OpenCode types leak into
the public surface.

### 5.1 Model references & policy

```ts
type ModelTier = "fast" | "balanced" | "powerful";

type ModelRef =
  | { tier: ModelTier }                          // provider-agnostic (default)
  | { providerID: string; modelID: string };     // explicit override

interface ModelPolicy {
  tiers: Record<ModelTier, { providerID: string; modelID: string }>;
  defaultTier: ModelTier;                         // used when an agent omits `model`
}
```

`ModelRef` defaults to a **tier**, so agents stay vendor-neutral unless they opt
into an explicit model.

### 5.2 Agent descriptor

```ts
interface AgentDescriptor {
  id: string;                     // stable, unique, e.g. "architect"
  description: string;            // human-facing; later usable for routing
  system: string;                 // system prompt
  name?: string;                  // display name (defaults to id)
  model?: ModelRef;               // tier or explicit; falls back to policy default
  tools?: string[];               // enabled tools (built-in, MCP, or custom names)
  permissions?: PermissionRule[];
  mode?: "primary" | "subagent";
  temperature?: number;
  maxTokens?: number;
  metadata?: Record<string, Json>;
}
```

### 5.3 Tool descriptor

Foundation-authored tools. Pass-through tools are just names in `AgentDescriptor.tools[]`.

```ts
interface ToolDescriptor {
  name: string;
  description: string;
  input: JSONSchema;              // JSON Schema for arguments (derived from Zod)
  execute(input: Json, ctx: ToolContext): Promise<ToolResult>;
  namespace?: string;
}
```

`tools[]` is just **names**, so pass-through and custom tools look identical to an
agent.

### 5.4 Run input / result

```ts
interface RunInput {
  prompt: string;
  directory?: string;             // workspace location (defaults to cwd)
  files?: Attachment[];
  sessionID?: string;             // resume an existing session
  signal?: AbortSignal;
}

interface RunResult {
  runID: string;
  sessionID: string;
  output: string;                 // final assistant text
  status: "completed" | "aborted" | "failed";
  usage?: { inputTokens: number; outputTokens: number; cost: number };
  error?: FoundryError;
}
```

### 5.5 Canonical event stream

Normalizes OpenCode's raw events into a stable, foundation-owned union:

```ts
type FoundryEvent =
  | { type: "run.started";    runID: string; agentID: string; sessionID: string }
  | { type: "text.delta";     text: string }
  | { type: "tool.started";   tool: string; input: Json }
  | { type: "tool.completed"; tool: string; result: ToolResult }
  | { type: "tool.failed";    tool: string; error: FoundryError }
  | { type: "run.completed";  result: RunResult }
  | { type: "run.failed";     error: FoundryError };
```

### 5.6 The `Foundry` handle

Thin; holds **no hidden** agent state. A catalog is only what you explicitly pass in.

```ts
interface FoundryOptions {
  modelPolicy: ModelPolicy;
  agents?: AgentDescriptor[];     // optional catalog, resolvable by id
  tools?: ToolDescriptor[];       // custom foundation tools
  runtime?: RuntimeOptions;       // auto-manage local host, or connect external
  plugins?: OpenCodePlugin[];     // extra OpenCode plugins
}

interface Foundry {
  readonly agents: ReadonlyMap<string, AgentDescriptor>;
  run(agent: AgentDescriptor | string, input: RunInput): Promise<RunResult>;
  stream(agent: AgentDescriptor | string, input: RunInput): AsyncIterable<FoundryEvent>;
  close(): Promise<void>;
}
```

### 5.7 Supporting types

```ts
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JSONSchema = Record<string, unknown>;   // produced by Zod's JSON Schema emitter

interface PermissionRule {
  action: string;                              // e.g. "edit", "bash", "deploy"
  resource: string;                            // glob pattern
  effect: "allow" | "deny" | "ask";
}

interface Attachment {
  uri: string;                                 // e.g. "file:///project/plan.md"
  mimeType?: string;
}

interface ToolResult {
  content: string;                             // model-visible result text
  isError?: boolean;
}

interface ToolContext {
  signal: AbortSignal;                         // cancellation
  progress(status: string): Promise<void>;     // optional progress reporting
}

type OpenCodePlugin = unknown;                 // re-exported SDK plugin type
```

---

## 6. Authoring Surfaces

### 6.1 Code API (source of truth)

Thin typed helpers — identity + runtime validation:

```ts
const architect = defineAgent({
  id: "architect",
  description: "Turns an idea into a design plan",
  system: "You are the Architect. …",
  model: { tier: "powerful" },
  tools: ["read", "grep", "glob", "write"],
  mode: "primary",
});

const modelPolicy = defineModelPolicy({
  tiers: {
    fast:     { providerID: "ollama",     modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "…" },
  },
  defaultTier: "balanced",
});
```

Helpers: `defineAgent()`, `defineTool()`, `defineModelPolicy()`, `defineConfig()`.

### 6.2 Markdown agents

Frontmatter + body; the loader parses into the **exact same** `AgentDescriptor`:

```md
---
id: architect
description: Turns an idea into a design plan
model: { tier: powerful }
tools: [read, grep, glob, write]
mode: primary
---

You are the Architect. Given an idea, produce a design plan…
```

### 6.3 Project config (TypeScript only, v1)

```ts
// foundry.config.ts
export default defineConfig({
  modelPolicy,                 // ModelPolicy
  agents: "./agents",          // dir of *.md → loadAgents(dir)
  tools: [securityScan],       // custom ToolDescriptors
  runtime: { mode: "embedded" },
});
```

### 6.4 Loading & resolution rules

- `loadAgents(dir)` reads `agents/*.md`, validates frontmatter, returns
  `AgentDescriptor[]`. Code-defined and markdown agents are interchangeable — both
  feed `createFoundry({ agents })` or pass directly to `run()`.
- `tools[]` entries are **plain tool names, passed through unchanged** to OpenCode.
  A name resolves to a custom (foundation-authored) tool registered under the same
  `name`, a built-in OpenCode tool, or an MCP tool. The foundation validates
  custom-tool *definitions* (unique names); names it does not recognise are passed
  through, since OpenCode owns built-in/MCP resolution. (OpenCode tool names cannot
  contain `:`, so no `custom:`-style prefix is used.)
- `createFoundry(config)` wires the catalog, builds the bridge plugin, and lazily
  boots the host on first run.

---

## 7. Package Structure

```
src/
├── index.ts            # public API surface (the only entry consumers import)
├── descriptors/        # AgentDescriptor · ToolDescriptor · ModelPolicy + Zod schemas + define* helpers
├── config/             # defineConfig · FoundryConfig
├── loader/             # loadAgents() — markdown + frontmatter parsing
├── bridge/             # the OpenCode plugin: descriptors → agent/tool/model/permissions
├── runtime/            # createFoundry · Foundry handle · session mgmt · event translation
│   ├── events.ts       # FoundryEvent + SDK→Foundry event translator
│   └── errors.ts       # FoundryError + normalization
test/                   # mirrors src/
```

Only `bridge/` and `runtime/` may import `@opencode/*`. `descriptors/`, `config/`,
and `loader/` are pure.

### 7.1 Toolchain

- Node ≥ 24, TypeScript (strict)
- Build: **tsup**
- Test: **vitest**
- Package manager: **pnpm**
- Validation / JSON Schema: **Zod** (v4 emits JSON Schema natively)

---

## 8. Error Model

One normalized error type:

```ts
interface FoundryError extends Error {
  code: FoundryErrorCode;
  details?: Json;               // e.g. Zod issue paths
  retryable?: boolean;
  cause?: unknown;
}

type FoundryErrorCode =
  | "INVALID_DESCRIPTOR" | "UNKNOWN_AGENT"
  | "RUNTIME_BOOT_FAILED" | "RUN_FAILED";
```

Validation failures surface Zod issues (with paths) wrapped in `FoundryError` —
never raw Zod output. Tool/SDK errors are normalized at the bridge boundary so
callers never branch on SDK-specific error shapes.

---

## 9. Testing Strategy

Driven by TDD during implementation:

- **Pure unit tests** — descriptors, `define*` helpers, `loadAgents` parsing,
  tier/model resolution, and the SDK→`FoundryEvent` translator (table-driven,
  fixture-based). No OpenCode boot.
- **Bridge tests** — assert a descriptor produces the expected OpenCode
  agent/tool/model transform calls, using a stubbed `ctx`.
- **Runtime integration tests** — boot the embedded host and run a real agent
  against a deterministic model (stub / local provider), covering `stream()` and
  `run()`, abort via `AbortSignal`, and error normalization.

---

## 10. Open Questions

Neither item blocks implementation; defaults are stated so work can proceed.

- **Final package name/scope.** Working name is `@foundry/core` and that is the
  name used throughout this spec and in `package.json` until renamed. Since the
  repo is `codename-foundry`, the name is a branding decision that must be settled
  before the first publish, not before implementation.
- **Deterministic test model.** The runtime integration test needs a deterministic
  provider. Default approach: register a stub model via `ctx.provider.transform`
  backed by a local OpenAI-compatible echo endpoint, so tests exercise the real
  OpenCode request path without network or cost. Fallback if that proves flaky:
  recorded event fixtures replayed through a stubbed `ctx`.

---

## 11. Future Layers (out of scope for this spec)

Each will get its own spec → plan → implementation cycle:

1. **Orchestration** — multi-agent coordination, handoffs, shared artifacts/context.
2. **Agent library** — Architect, Engineer, Reviewer, Product, Security, …
3. **Interfaces** — CLI, API, web UI.
4. **Supporting** — run persistence/observability, evals.
