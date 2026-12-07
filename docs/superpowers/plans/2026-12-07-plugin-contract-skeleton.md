# Plugin Contract Skeleton Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the core plugin contract skeleton: `plugins` config, `definePlugin`, contract validation and mode matrix, run/workflow event sinks with correlation, an additive `knownTools` capability option, docs and a pack-smoke peer-dependency proof.

**Architecture:** A new `src/plugins/` area holds the public contract types, shape validation, mode/duplicate resolution, a synchronous sink dispatcher, and hidden symbols for run/workflow context. `createFoundry` resolves plugins before booting a host or container, attaches the dispatcher to the runtime, and wraps the run and workflow generators so sinks see events in-band. Provider-route and brokered-tool sections are typed and validated but rejected in isolated mode until #127/#128 implement them.

**Tech Stack:** TypeScript (ESM, strict), Zod, Vitest, mise, Node ≥ 26.4.

**Spec:** `docs/superpowers/specs/2026-12-07-plugin-contract-design.md`

**Delivery:** nine delivery tasks plus a final verification; each ends with its own tests and a commit, and can be a small PR.

## Global Constraints

- `apiVersion` is the literal `1` (`PLUGIN_API_VERSION`); unknown versions, unknown keys, empty sections and a plugin with no section are `INVALID_DESCRIPTOR`.
- Plugins are trusted host code. No sandbox, no vendor dependency in core, no package-name resolution by core.
- Mode matrix: `providerRoutes` and `brokeredTools` are isolated-only; `sinks` work in embedded, client and isolated. Unsupported mode/section pairs fail before any host or container starts with `details: { plugin, section, mode }`.
- #142 does not implement provider routes or brokered tools. In isolated mode they are rejected with an explicit "not implemented yet; see #127/#128" `INVALID_DESCRIPTOR`; #127/#128 remove that guard. They are never silently ignored.
- Sinks are synchronous, non-blocking observers. Delivery is in-band with the runtime; there is no background pump. A thrown sink error goes to `onError` (a throw there is swallowed) and never changes a run's status, output or usage.
- Run-scope sink events carry `runID` on every event and optional `workflowID`, `stepID`, `parallelID` when the run is a workflow step or verifier run. Events are passed by reference; non-mutation is a trusted-code rule.
- `EventSink.close()` is called on every `Foundry.close()` path, in config order, with a 5 s per-sink timeout and isolated errors. No event is delivered after close. `close()` is idempotent.
- `validateCapabilities(input, options?: { knownTools?: readonly string[] })` is additive. Built-ins remain the default; configured brokered names are accepted; an arbitrary unknown tool is still rejected.
- Public API additions only. Existing `stream()`, `run()`, `streamWorkflow()` and `runWorkflow()` behavior is unchanged apart from sink delivery.
- No comments in `src/` beyond JSDoc on exported/public symbols. No new dependencies. Historical design records and the `CHANGELOG` keep their original repository links.
- Every task that changes the public API runs `mise run docs`, commits the regenerated `docs/api`, then runs `mise run docs-check`. Install from the lockfile (`pnpm install --frozen-lockfile`) first; a stale TypeDoc 0.27.x produces unrelated drift against the committed 0.28.x docs.

## Review Focus

- A sink that throws, rejects or hangs `close()` cannot fail a run or `Foundry.close()`; `onError` is isolated and other sinks still receive the event.
- A provider route or brokered tool declared in an unsupported mode (including isolated before #127/#128) fails before runtime boot instead of becoming a silent no-op.
- Duplicate plugin/sink/tool/provider IDs and a brokered name shadowing a built-in or custom tool fail rather than resolving last-wins.
- A capability naming a configured brokered tool passes through `knownTools`, while an unconfigured name still fails; a cap never widens the manifest.
- Run sink events remain attributable under concurrent runs and abandoned streams: every event has the correct `runID`, workflow context never leaks across runs, and no event arrives after `close()`.

---

### Task 1: Contract types, `definePlugin`, plugin/sink validation

**Files:**
- Create: `src/plugins/contract.ts`, `src/plugins/definePlugin.ts`
- Test: `test/plugins/contract.test.ts`

**Interfaces:**
- `export const PLUGIN_API_VERSION = 1 as const`
- `export interface FoundryPlugin { id: string; apiVersion: 1; providerRoutes?: ProviderRoute[]; brokeredTools?: BrokeredTool[]; sinks?: EventSink[] }`
- `export type SinkScope = "run" | "workflow" | "executor"`
- `export type SinkEvent = { scope: "run"; runID: string; workflowID?: string; stepID?: string; parallelID?: string; event: FoundryEvent } | { scope: "workflow"; event: WorkflowEvent } | { scope: "executor"; event: ExecutorEvent }`
- `export interface EventSink { id: string; scopes?: readonly SinkScope[]; types?: readonly string[]; onEvent(event: SinkEvent): void; onError?(error: unknown, event: SinkEvent): void; close?(): void | Promise<void> }`
- `export function definePlugin(plugin: FoundryPlugin): FoundryPlugin`
- `contract.ts` declares every public type in this task, including the route, credential, brokered-tool and executor types that Task 2 validates, so `SinkEvent` can reference them. Task 1's `definePlugin` validates the plugin and sink sections; Task 2 adds route/tool validation.

- [ ] **Step 1: Write failing tests** in `test/plugins/contract.test.ts`:
  - `PLUGIN_API_VERSION` is `1`; `definePlugin(valid)` returns the same object (`toBe`).
  - valid: a sinks-only plugin `{ id: "atypica.test", apiVersion: 1, sinks: [{ id: "s", onEvent() {} }] }`.
  - rejects: missing/empty `id`, `id: "Bad ID"`, `apiVersion: 2`, no sections, `sinks: []`, duplicate sink IDs, sink with no `onEvent`, sink with `scopes: ["nope"]`, sink `types` containing a non-string, unknown keys on the plugin and on the sink.
  - the thrown error is `FoundryError` with `code: "INVALID_DESCRIPTOR"` and a message naming the bad field.
- [ ] **Step 2: Run** `mise run test -- test/plugins/contract.test.ts`; expect missing-module failures.
- [ ] **Step 3: Implement** `contract.ts` (types only plus the constant) and `definePlugin.ts` with Zod strict objects for the plugin and sink. Validate and return the original object. Use `fromZodError(error, "INVALID_DESCRIPTOR", "Invalid plugin")`.
- [ ] **Step 4: Run** `mise run test -- test/plugins/contract.test.ts && mise run typecheck`; expect pass.
- [ ] **Step 5: Commit** `feat: add the plugin contract types`.

---

### Task 2: Route, credential and brokered-tool shape validation

**Files:**
- Modify: `src/plugins/definePlugin.ts`
- Test: `test/plugins/contract.test.ts`

**Interfaces:**
- `export type ProviderAuth = { type: "bearer" } | { type: "header"; header: string; headers?: Record<string, string> } | { type: "query"; parameter: string } | { type: "none" }`
- `export type CredentialSource = string | { getToken(context: { signal: AbortSignal }): Promise<{ token: string; expiresAt?: Date }> }`
- `export interface ProviderRoute { providerID: string; baseURL: string; modelPaths: string[]; auth: ProviderAuth; credential?: CredentialSource }`
- `export interface BrokeredTool { name: string; description: string; input: JSONSchema; execute(input: unknown, context: BrokeredToolContext): Promise<ToolResult>; namespace?: string; egress?: { hosts: string[]; methods?: string[] }; timeoutMs?: number; maxInputBytes?: number; maxOutputBytes?: number }`
- `export interface BrokeredToolContext { signal: AbortSignal; runID: string; sessionID: string; agentID: string; callID: string; progress(status: string): void }`
- `export type ExecutorStep = "image" | "reap" | "network" | "proxy" | "agent" | "readiness" | "control" | "models"`
- `export type ExecutorEvent = { type: "executor.step.started"; executorID: string; step: ExecutorStep } | { type: "executor.step.completed"; executorID: string; step: ExecutorStep; durationMs: number } | { type: "executor.step.failed"; executorID: string; step: ExecutorStep; durationMs: number; error: FoundryError }`
- `definePlugin` validates `providerRoutes` and `brokeredTools` with the same strictness.

- [ ] **Step 1: Write failing tests** for:
  - valid routes: bearer with a static key; header with extra headers; query; `none` with no credential; `getToken` source.
  - invalid routes: `providerID: "bad id"`, `baseURL: "unix:/tmp/x"`, `baseURL` with a query, fragment or embedded credentials, empty `modelPaths`, `auth: "bearer"` without a credential, `auth: "none"` with a credential, header auth without `header`, query auth without `parameter`, empty static credential, `getToken` not a function.
  - valid brokered tools: minimal, with namespace, with `egress` hosts/methods, with bounds at the defaults and at the hard maxima.
  - invalid: bad tool name, empty description, non-object `input`, non-function `execute`, bad namespace, `egress.hosts` empty/non-string, `timeoutMs` 0/300001/non-integer, `maxInputBytes`/`maxOutputBytes` out of range.
- [ ] **Step 2: Run** `mise run test -- test/plugins/contract.test.ts`; expect failures.
- [ ] **Step 3: Implement** the additional Zod schemas and have `definePlugin` call them. Validate `baseURL` with `new URL`, require `http:`/`https:`, and reject username/password/search/hash. Reject `unix:` explicitly.
- [ ] **Step 4: Run** `mise run test -- test/plugins/contract.test.ts && mise run typecheck`; expect pass.
- [ ] **Step 5: Run** `mise run docs`, `git add docs/api`, `mise run docs-check`.
- [ ] **Step 6: Commit** `feat: validate plugin provider routes and brokered tools`.

---

### Task 3: `resolvePlugins`, duplicates, mode matrix and config wiring

**Files:**
- Create: `src/plugins/resolve.ts`
- Modify: `src/config/config.ts`, `src/loader/loadConfig.ts`
- Test: `test/plugins/resolve.test.ts`, `test/config/loadConfig.test.ts`

**Interfaces:**
- `export interface ResolvedSink { pluginID: string; sink: EventSink }`
- `export interface ResolvedPlugins { plugins: FoundryPlugin[]; providerRoutes: ProviderRoute[]; brokeredTools: BrokeredTool[]; brokeredToolNames: string[]; sinks: ResolvedSink[] }`
- `export function resolvePlugins(plugins: readonly FoundryPlugin[] | undefined, options: { mode: "embedded" | "client" | "isolated"; customToolNames?: readonly string[] }): ResolvedPlugins`
- `FoundryConfig.plugins?: FoundryPlugin[]` with JSDoc.
- `loadFoundryConfig` validates `plugins` after `tools` and `runtime`; it passes the runtime mode (default `"embedded"`) and the custom tool names.

- [ ] **Step 1: Write failing tests**:
  - empty/undefined plugins → empty resolved sections.
  - duplicate plugin IDs; duplicate sink IDs across plugins.
  - duplicate provider route IDs within and across plugins; duplicate brokered names; a brokered name equal to `read`, `shell`, `webfetch`, `patch` or a custom `config.tools` name → `INVALID_DESCRIPTOR`.
  - sinks are returned in config order with the owning plugin ID.
  - embedded/client with `providerRoutes` or `brokeredTools` → `INVALID_DESCRIPTOR` with `details: { plugin, section, mode }`.
  - isolated with `providerRoutes` or `brokeredTools` → `INVALID_DESCRIPTOR` naming #127/#128 (temporary guard).
  - sinks are accepted in all three modes.
  - `loadFoundryConfig` accepts a `plugins` key with a sinks-only plugin; rejects a non-array `plugins`; rejects a route in embedded mode; keeps unknown config keys rejected.
- [ ] **Step 2: Run** `mise run test -- test/plugins/resolve.test.ts test/config/loadConfig.test.ts`; expect failures.
- [ ] **Step 3: Implement** `resolve.ts` by calling `definePlugin` for each entry, then checking duplicates, shadowing, and the mode matrix. Use a local `BUILTIN_TOOL_NAMES` set containing the spec's built-in list. Add `plugins` to `CONFIG_KEYS`, `FoundryConfig`, and `validateConfig`.
- [ ] **Step 4: Run** `mise run test -- test/plugins/resolve.test.ts test/config/loadConfig.test.ts && mise run typecheck`; expect pass.
- [ ] **Step 5: Run** `mise run docs`, `git add docs/api`, `mise run docs-check`.
- [ ] **Step 6: Commit** `feat: resolve and validate plugin config`.

---

### Task 4: Sink dispatcher and hidden context symbols

**Files:**
- Create: `src/plugins/dispatcher.ts`, `src/plugins/sinkContext.ts`
- Test: `test/plugins/dispatcher.test.ts`

**Interfaces:**
- `export const SINK_CLOSE_TIMEOUT_MS = 5_000`
- `export interface SinkDispatcher { emit(event: SinkEvent): void; close(): Promise<void> }`
- `export function createSinkDispatcher(sinks: readonly ResolvedSink[]): SinkDispatcher`
- `sinkContext.ts`: `SINK_DISPATCH`, `BROKERED_TOOL_NAMES`, `SINK_CONTEXT` symbols; `export interface SinkContext { workflowID?: string; stepID?: string; parallelID?: string }`; `withSinkContext(input: RunInput, context: SinkContext): RunInput`; `readSinkContext(input: RunInput): SinkContext | undefined`; `dispatchSink(host: Foundry, event: SinkEvent): void`; `knownBrokeredTools(host: Foundry): readonly string[]`.

- [ ] **Step 1: Write failing tests**:
  - scope filter: a run-only sink ignores workflow/executor events; omitted `scopes` receives all.
  - type filter: a `types: ["run.completed"]` sink ignores `text.delta`; a workflow `step.event` whose inner event is `text.delta` is filtered by the outer `step.event`.
  - order: sinks receive in config order; every matching sink sees the same event object.
  - errors: a throwing sink calls `onError`; a throwing `onError` is swallowed; a sink without `onError` is swallowed; later sinks still receive the event.
  - close: called once, in config order; synchronous and promise-returning closes; a never-resolving close is bounded by `SINK_CLOSE_TIMEOUT_MS` (fake timers); a throwing close is isolated; `emit` after `close` does nothing; `close` twice is a no-op.
  - `withSinkContext` round-trips `workflowID`/`stepID`/`parallelID`; `dispatchSink` calls the hidden dispatcher; `knownBrokeredTools` returns `[]` when absent and the names when present.
- [ ] **Step 2: Run** `mise run test -- test/plugins/dispatcher.test.ts`; expect failures.
- [ ] **Step 3: Implement** the dispatcher and helpers. `emit` must be synchronous; use a `closed` flag. `close` sets the flag first and uses a per-sink `Promise.race` with a cleared timer.
- [ ] **Step 4: Run** `mise run test -- test/plugins/dispatcher.test.ts && mise run typecheck`; expect pass.
- [ ] **Step 5: Commit** `feat: add the plugin sink dispatcher`.

---

### Task 5: Run sink dispatch, `knownTools` and `createFoundry` wiring

**Files:**
- Modify: `src/runtime/foundry.ts`, `src/runtime/capabilities.ts`, `src/index.ts`
- Test: `test/runtime/foundry.test.ts`, `test/runtime/capabilities.test.ts`

**Interfaces:**
- `validateCapabilities(input: unknown, options?: { knownTools?: readonly string[] }): CapabilitySet`; export `ValidateCapabilitiesOptions`.
- `createFoundry` calls `resolvePlugins` before `resolveIsolatedConfig`, creates a dispatcher, stores `brokeredToolNames`, and attaches `[SINK_DISPATCH]` and `[BROKERED_TOOL_NAMES]` to the returned runtime.
- Rename the current `stream` implementation to `streamInternal(ref, input, runID)`; the public `stream` generates the run ID, reads the sink context, and dispatches `{ scope: "run", runID, ...context, event }` before each yield.
- Pass `{ knownTools: brokeredToolNames }` to `validateCapabilities` in the run path.

- [ ] **Step 1: Write failing tests**:
  - `createFoundry` with a sink and a fake host: `run()` produces `run.started`, `text.delta`, `run.completed`; the sink sees each with the same `runID` and `event` object; the run result is unchanged.
  - a sink that throws does not fail the run; `onError` receives the error.
  - two concurrent runs get distinct `runID`s; no event is attributed to the wrong run.
  - abandoning a `stream()` after one event stops later sink delivery for that run.
  - `validateCapabilities` accepts a configured `knownTools` name; without the option it rejects the same name; built-ins still pass; an arbitrary unknown name still fails; the schema does not widen `KNOWN_TOOLS`.
  - `createFoundry` rejects a plugin with provider routes/brokered tools in embedded/client before the fake host is used (or before `__host` creation is observed).
- [ ] **Step 2: Run** `mise run test -- test/runtime/foundry.test.ts test/runtime/capabilities.test.ts`; expect failures.
- [ ] **Step 3: Implement** the capability option, the plugin resolution/dispatcher wiring, the stream wrapper and the hidden runtime properties.
- [ ] **Step 4: Run** `mise run test -- test/runtime/foundry.test.ts test/runtime/capabilities.test.ts && mise run typecheck`.
- [ ] **Step 5: Run** `mise run docs`, `git add docs/api`, `mise run docs-check`.
- [ ] **Step 6: Commit** `feat: dispatch run events to plugin sinks`.

---

### Task 6: Workflow sink dispatch, correlation and capability threading

**Files:**
- Modify: `src/orchestration/run.ts`, `src/orchestration/verify.ts`
- Test: `test/orchestration/run.test.ts`

**Interfaces:**
- Public `streamWorkflow` wraps the current body (`streamWorkflowInternal`) and dispatches `{ scope: "workflow", event }` for every yielded `WorkflowEvent`.
- `executeStep` passes `withSinkContext(runInput, { workflowID: workflow.id, stepID: step.id, ...(parallelID ? { parallelID } : {}) })` to `foundry.stream`.
- `executeVerify` passes the same context with `stepID: verify.id` to `runVerifiers`; `RunVerifiersInput.sinkContext?: SinkContext`; the verifier run input uses `withSinkContext`.
- `resolveCapabilities` takes `knownTools`; `executeStep` and `executeVerify` pass `knownBrokeredTools(foundry)`.

- [ ] **Step 1: Write failing tests** with a fake foundry that records dispatched sink events and `RunInput`s:
  - `streamWorkflow` dispatches `workflow.started`, step/verify events and the terminal event in order.
  - a workflow step's `RunInput` carries the hidden context with the workflow ID, step ID and parallel ID when applicable.
  - a verifier run's `RunInput` carries the workflow ID and verify ID as `stepID`.
  - a step capability naming a configured brokered tool is accepted when the fake foundry exposes `[BROKERED_TOOL_NAMES]`; without it the step fails with `INVALID_DESCRIPTOR`.
  - a throwing workflow sink does not fail the workflow; `runWorkflow` still resolves.
- [ ] **Step 2: Run** `mise run test -- test/orchestration/run.test.ts`; expect failures.
- [ ] **Step 3: Implement** the wrapper, context threading and `knownTools` call sites.
- [ ] **Step 4: Run** `mise run test -- test/orchestration/run.test.ts && mise run typecheck`.
- [ ] **Step 5: Run** `mise run docs`, `git add docs/api`, `mise run docs-check`.
- [ ] **Step 6: Commit** `feat: dispatch workflow events and run context to plugin sinks`.

---

### Task 7: Close sinks on every path

**Files:**
- Modify: `src/runtime/foundry.ts`
- Test: `test/runtime/foundry.test.ts`, `test/runtime/isolated/wiring.test.ts`

**Interfaces:**
- `Foundry.close()` runs the existing host/executor teardown in a `try` and always `await dispatcher.close()` in a `finally`; it remains idempotent.
- No sink event is delivered after `close()` starts.

- [ ] **Step 1: Write failing tests**:
  - embedded fake host: `close()` calls each sink's `close` once, in config order, even when no run happened.
  - `close()` twice calls sink close once.
  - a fake host whose `close()` throws still closes the sinks.
  - isolated fake executor path closes the sinks (use `internals.__createExecutor` with a minimal fake).
  - after `close()`, a sink receives no further events.
- [ ] **Step 2: Run** `mise run test -- test/runtime/foundry.test.ts`; expect failures.
- [ ] **Step 3: Implement** the `try/finally` in `close`; keep the existing executor/host teardown order.
- [ ] **Step 4: Run** `mise run test -- test/runtime/foundry.test.ts && mise run typecheck`.
- [ ] **Step 5: Commit** `fix: close plugin sinks on every path`.

---

### Task 8: Public exports, guides, threat model and roadmap

**Files:**
- Create: `docs/guide/plugins.md`
- Modify: `src/index.ts`, `test/index.test.ts`, `docs/guide/runtime.md`, `docs/guide/getting-started.md`, `README.md`, `docs/security/threat-model.md`, `docs/roadmap.md`

**Interfaces:**
- Export from `src/index.ts`: `definePlugin`, `PLUGIN_API_VERSION`, and the types `FoundryPlugin`, `ProviderRoute`, `ProviderAuth`, `CredentialSource`, `BrokeredTool`, `BrokeredToolContext`, `EventSink`, `SinkEvent`, `SinkScope`, `ExecutorEvent`, `ExecutorStep`, `ValidateCapabilitiesOptions`.
- `docs/guide/plugins.md` covers: the imported-plugin model, `definePlugin`, the mode matrix, a sinks example, the 5 s close rule, and that provider routes/brokered tools are reserved and tracked in #127/#128.
- `docs/guide/runtime.md`, `docs/guide/getting-started.md` and `README.md` link to the guide.
- `docs/security/threat-model.md`: add event sinks to §2 trust boundaries and a short §7 "Not protected" entry; note sinks receive sensitive events and can export host-side. Provider routes/brokered tools stay documented as future contract kinds.
- `docs/roadmap.md`: move `F16` from `Later` to `Now`; change the item to note "#142 in progress" and keep the child issue links.

- [ ] **Step 1: Write the failing `test/index.test.ts` assertion** that `definePlugin` and `PLUGIN_API_VERSION` are exported and `definePlugin` returns the same object.
- [ ] **Step 2: Run** `mise run test -- test/index.test.ts`; expect failure.
- [ ] **Step 3: Add the exports and write the docs/roadmap edits.**
- [ ] **Step 4: Run** `mise run test -- test/index.test.ts && mise run docs`, `git add docs/api`, `mise run docs-check`.
- [ ] **Step 5: Commit** `docs: document the plugin contract skeleton`.

---

### Task 9: Pack-smoke peer-dependency fixture

**Files:**
- Create: `scripts/pack-smoke/plugin/package.json`, `scripts/pack-smoke/plugin/index.ts`, `scripts/pack-smoke/plugin/tsconfig.json`
- Modify: `scripts/pack-smoke.mjs`

**Interfaces:**
- Fixture plugin package: private ESM `foundry-plugin-smoke`, peer dependency `@atypica/foundry` set to `"*"` (the fixture proves resolution, not a published range), index imports `definePlugin` and declares a sinks-only plugin with an `onEvent` that counts events.
- `pack-smoke.mjs`: after writing the solo consumer files, copy the fixture into `soloDir/plugin`, include `foundry-plugin-smoke: "file:./plugin"` in the solo dependencies before `npm install`, then typecheck the plugin with its own tsconfig and import both `@atypica/foundry` and `foundry-plugin-smoke`; assert the plugin's `id` and that it was resolved from the consumer's one Foundry copy.

- [ ] **Step 1: Add the fixture files and the `pack-smoke.mjs` wiring.**
- [ ] **Step 2: Run** `mise run pack-smoke`; expect pass, including the plugin typecheck and import.
- [ ] **Step 3: Run** `git status --short`; only the fixture and script changes are present.
- [ ] **Step 4: Commit** `test: prove the plugin peer dependency in pack-smoke`.

---

### Task 10: Full verification

**Files:** none expected; fix any failing task in place.

- [ ] **Step 1: Run** `mise run install && mise run test`.
- [ ] **Step 2: Run** `mise run typecheck && mise run build && mise run test-examples`.
- [ ] **Step 3: Run** `mise run pack-smoke && mise run docs-check`.
- [ ] **Step 4: Run** `git status --short`; only intended files and generated `docs/api` are present.
- [ ] **Step 5: Commit any final fixes** with a focused message, or leave the branch clean for review.
