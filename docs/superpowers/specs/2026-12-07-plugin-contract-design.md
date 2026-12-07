# Plugin Contract for Provider Routes, Brokered Tools and Event Sinks — Design

**Date:** 2026-12-07
**Status:** Approved
**Roadmap item:** F16
**Source:** [issue #126](https://github.com/atypica-uk/foundry/issues/126)

---

## 1. Intent

Foundry's extension points only work in embedded mode. `defineTool` and the
bridge plugin add in-process tools there; isolated mode rejects a non-empty
`tools` config. Model proxy routes are a fixed registry plus static
`providerBaseURLs`/`credentials`. Telemetry is available as events and
`RunUsage`, but there is no supported way to attach an exporter. Any capability
beyond the built-in set therefore has to be added to core, which pulls
provider- and vendor-specific dependencies into a package that promises none.

This design adds one host-side plugin contract with three extension kinds:

1. **Provider routes and credential sources** — upstream URL, model-path
   allowlist, auth scheme and a credential source that may be static or
   refreshing.
2. **Brokered tools** — tools whose handler runs outside the agent container,
   holds its own credentials and egress policy, and is reachable from the agent
   only through an authenticated channel.
3. **Event sinks** — observers of run, workflow and executor lifecycle events,
   in every runtime mode.

The contract is implemented in core; the extension kinds are implemented in
separate child issues and packaged as separate npm packages with a peer
dependency on `@atypica/foundry`. Core keeps zero dependencies on any cloud or
vendor SDK. This document is the contract: child issues fill in the
per-kind mechanics, but may not widen it without a spec addendum.

## 2. Goals

- A single `FoundryPlugin` type with optional `providerRoutes`,
  `brokeredTools` and `sinks` sections, imported into `foundry.config.ts` and
  validated by `createFoundry` before any host or container starts.
- Provider routes that extend or override the isolated proxy registry without
  editing core, including a `CredentialSource` that can mint and refresh tokens
  host-side.
- Brokered tools that give isolated agents a narrowly scoped capability while
  the agent container keeps `--network none` and never sees the broker's
  credentials.
- Event sinks that receive normalized lifecycle events in embedded, client and
  isolated modes, have no mutation or abort API, and cannot fail a run.
- A clear mode matrix: unsupported extension kinds fail loudly instead of
  becoming silent no-ops.
- Packaging and compatibility rules that let a plugin live in its own package,
  carry vendor SDKs, and share exactly one copy of `@atypica/foundry`.
- A threat-model section for each extension kind, including the residual risk
  that plugins are trusted host code.

## 3. Non-Goals

- Implementing the three extension kinds in this change. This spec is the
  contract; the core skeleton and per-kind work are child issues (§12).
- Sandboxing plugin code. A plugin runs in the caller's host process with the
  caller's privileges, exactly like a custom tool or an OpenCode plugin.
- Loading plugins by package specifier. The config imports plugin factories;
  core never resolves package names or installs anything.
- A plugin marketplace, registry, signature scheme or automatic updates.
- Provider wire-protocol translation beyond HTTP forwarding and auth. A route
  forwards; it does not translate between provider APIs.
- Plugins that add agents, workflows, permissions or model tiers. The three
  sections are the v1 surface.
- Provider routes or brokered tools in embedded/client mode. Embedded already
  has `defineTool`; client mode's remote server owns providers and tools.
- A broker sidecar with enforced network policy. V1 runs the handler host-side;
  the egress policy is declarative (§7.4). A sidecar can enforce it later
  without changing the contract.
- Fine-grained proxy authorization per call, per-run credential budgets, or
  proxy-side token accounting. Those remain operational follow-ups.
- Async or back-pressured sink delivery. Sinks are synchronous, non-blocking
  observers; a sink that needs I/O queues it itself.
- Hot reload of plugins or config. `Foundry` is created once and closed.

## 4. Approaches

1. **One `FoundryPlugin` object imported into config (chosen).** Each plugin
   declares optional sections; `definePlugin` validates the static shape;
   `createFoundry` resolves the sections by mode. One identity, one
   `apiVersion`, one trust decision, one config key. Multi-kind packages are
   natural. No dynamic module resolution in core.
2. **Three independent config arrays.** `providerRoutes`, `brokeredTools` and
   `eventSinks` are each a top-level config key. Smaller per-kind types and a
   very explicit mode matrix, but three registration surfaces, three version
   stories and an awkward home for a package that ships more than one kind.
3. **Package specifiers resolved by core.** `plugins: ["@atypica/foundry-otel"]`
   with core importing a manifest. Most declarative, but pushes resolution,
   loading and supply-chain decisions into core and fights the existing
   "config is imported, type-checked code" model.

Approach 1 wins because it matches the project's direction: config is code,
core has no vendor dependencies, features ship as small independently
reviewable changes, and trust is explicit. It also leaves a single place to
enforce the mode matrix and duplicate-name rules. A generic `setup(ctx)`
mutator, like OpenCode's bridge plugin, is deliberately excluded: it widens
the surface, makes static validation harder, and the three kinds do not need
it. Functions live inside the declarations (`execute`, `getToken`) instead.

## 5. Contract Shape

### 5.1 Config surface

```ts
// src/config/config.ts
export interface FoundryConfig {
  modelPolicy: ModelPolicy;
  agents?: AgentsConfig;
  tools?: ToolDescriptor[];
  /** Host-side extensions; see the plugin contract. */
  plugins?: FoundryPlugin[];
  runtime?: RuntimeOptions;
  validateModels?: boolean;
  retry?: Partial<RetryConfig>;
}
```

`loadFoundryConfig` adds `plugins` to `CONFIG_KEYS`, validates the array with
the same rules as `createFoundry`, and rejects unsupported mode/section pairs.
`defineConfig` remains identity.

```ts
import { defineConfig } from "@atypica/foundry";
import { vertex } from "@atypica/foundry-plugin-vertex";
import { otel } from "@atypica/foundry-plugin-opentelemetry";
import { httpGet } from "@atypica/foundry-plugin-http-get";

export default defineConfig({
  modelPolicy,
  agents: "./agents",
  runtime: { mode: "isolated" },
  plugins: [
    vertex({ project: "my-project", location: "europe-west4" }),
    otel({ endpoint: "http://collector:4318" }),
    httpGet({ hosts: ["docs.example.com"] }),
  ],
});
```

### 5.2 Plugin

```ts
/** One installed plugin. A plugin must declare at least one section. */
export interface FoundryPlugin {
  /** Stable identity, e.g. "atypica.vertex". Unique across the config. */
  id: string;
  /** Contract version accepted by this release. */
  apiVersion: 1;
  providerRoutes?: ProviderRoute[];
  brokeredTools?: BrokeredTool[];
  sinks?: EventSink[];
}

/** Validates and returns a plugin unchanged; throws INVALID_DESCRIPTOR. */
export function definePlugin(plugin: FoundryPlugin): FoundryPlugin;
```

- `id` matches `^[a-z0-9][a-z0-9._-]*$`; first-party packages use the
  `atypica.` prefix. IDs are unique; duplicates are `INVALID_DESCRIPTOR`.
- `apiVersion` is the literal `1`. An unknown version is rejected by name and
  supported versions, not silently ignored.
- A plugin with no section, or a present section that is empty, is rejected.
- Unknown keys at every level are rejected, consistent with `FoundryConfig`.

### 5.3 Provider routes

```ts
export type ProviderAuth =
  | { type: "bearer" }
  | { type: "header"; header: string; headers?: Record<string, string> }
  | { type: "query"; parameter: string }
  | { type: "none" };

/** A static API key, or a host-side source that can mint/refresh a token. */
export type CredentialSource =
  | string
  | {
      getToken(context: { signal: AbortSignal }): Promise<{
        token: string;
        /** Enables refresh scheduling; omitted means no refresh is needed. */
        expiresAt?: Date;
      }>;
    };

export interface ProviderRoute {
  /** The providerID used by the model policy and agent descriptors. */
  providerID: string;
  /** http(s) only; no embedded credentials, query or fragment. */
  baseURL: string;
  /** Proxy model paths; same `*` glob semantics as the built-in registry. */
  modelPaths: string[];
  auth: ProviderAuth;
  /** Required when auth is not `none`; a static key or a refreshing source. */
  credential?: CredentialSource;
}
```

- `providerID` matches `^[a-zA-Z0-9._-]+$` and is unique across the config
  (including a built-in override; only one plugin may declare it).
- A route is only used when its `providerID` appears in the model policy or an
  agent descriptor. A route for an unreferenced provider is inert, not an
  error; shape validation runs, but `getToken` is not called for an unreferenced
  route. A referenced provider with no route or credential remains
  `MODEL_UNAVAILABLE`.
- `baseURL` accepts `http:` and `https:` only. `unix:` is rejected: a route must
  not turn the proxy into a bridge to an arbitrary host socket such as Docker's.
  A path prefix is allowed; the proxy appends the model path to it.
- `modelPaths` are non-empty. `"*"` is accepted for local/unlisted providers but
  is documented as broad; first-party routes should be narrow.
- `auth` mirrors the proxy's auth union. `none` requires no credential and is
  the local-model/Ollama case; any other auth requires a credential source, and
  supplying one with `none` is `INVALID_DESCRIPTOR`.
- A static credential is a non-empty API key. OAuth-shaped strings are still
  rejected; a short-lived token is expressed as a `getToken` source instead.
- A `getToken` source runs in the host process. The executor calls it before
  starting the proxy and, when `expiresAt` is present, refreshes before expiry
  (the exact schedule and delivery mechanism belong to #127). The route's
  `auth` is the single source of the auth scheme; a credential source returns
  only a token, so #127 does not need per-source `scheme`/`header` fields.
  Credential
  resolution is a distinct pre-start step: a failed initial token must surface
  as `MODEL_UNAVAILABLE`, not be normalized into `RUNTIME_BOOT_FAILED` by the
  executor's generic wrapper. A failed refresh fails affected requests closed as
  `MODEL_UNAVAILABLE` without restarting the agent. A token never enters the
  agent container, the generated config, or an event stream.
- `IsolatedRuntimeOptions.proxy.credentials` becomes
  `Record<string, string | CredentialSource>` so the existing explicit override
  can use a refreshing source too; `providerBaseURLs` stays
  `Record<string, string>`. `loadFoundryConfig` stops requiring every
  credential entry to be a string and validates the union instead (#127).
- Routes compose per provider ID, lowest to highest precedence:
  1. the built-in registry;
  2. a plugin route;
  3. an explicit `runtime.proxy.providerBaseURLs` / `credentials` entry.

  Explicit runtime config therefore remains the operator override. A plugin
  route may override a built-in provider (for example a self-hosted
  OpenAI-compatible endpoint), but two plugins may not declare the same
  providerID. Only base URL and credential are overridden at level 3; auth and
  model paths stay with the route (or the registry). A providerID with no
  registry or plugin route but an explicit `providerBaseURLs` entry keeps
  today's unlisted-provider synthesis: bearer auth and a `"*"` model path.

### 5.4 Brokered tools

```ts
import type { JSONSchema } from "@atypica/foundry";
import type { ToolResult } from "@atypica/foundry";

export interface BrokeredTool {
  /** Must not shadow a built-in, denied or custom tool name. */
  name: string;
  description: string;
  input: JSONSchema;
  /** Runs host-side; its credentials never enter the agent container. */
  execute(input: unknown, context: BrokeredToolContext): Promise<ToolResult>;
  namespace?: string;
  /**
   * Declarative egress policy for auditing and first-party helpers. V1 cannot
   * enforce it against arbitrary host code; see §7.4.
   */
  egress?: { hosts: string[]; methods?: string[] };
  /** Default 30_000; hard maximum 300_000. */
  timeoutMs?: number;
  /** Default 64 KiB; hard maximum 1 MiB. */
  maxInputBytes?: number;
  /** Default 256 KiB; hard maximum 4 MiB. */
  maxOutputBytes?: number;
}

export interface BrokeredToolContext {
  signal: AbortSignal;
  runID: string;
  sessionID: string;
  agentID: string;
  callID: string;
  /** Best-effort progress; frames may be dropped if the call has already ended. */
  progress(status: string): void;
}
```

- A brokered tool is callable only when it is declared in the agent's `tools`
  list. In isolated mode an omitted or empty list still means no executable
  tools. The per-turn `CapabilitySet` filters brokered tools exactly like
  built-ins; a cap can only remove, never add.
- Names use the `ToolDescriptor` pattern. A brokered name may not collide with
  a built-in tool (including `read`, `write`, `edit`, `glob`, `grep`, `shell`,
  `patch`, `cd`, `webfetch`, `websearch`, `browser`, `mcp`, `task`, `subagent`,
  `question`, `form`, `machine`, `pty`), a custom `config.tools` entry, or
  another brokered tool. Shadowing is rejected rather than resolved by order.
- The handler runs in the host process. It closes over its own credential
  sources; core does not pass credentials to it. Core wraps every call so a
  throw, rejection or timeout becomes a tool failure and never an unhandled
  rejection or a crashed `Foundry`.
- An `execute` that resolves `ToolResult` with `isError: true` is a completed
  call with an error result; a throw, rejection or timeout is a failed call.
  Both surface as `tool.completed`/`tool.failed` to the model and count in
  `RunUsage.tools`.
- Size and time bounds are enforced on both sides of the channel. Input bytes
  are the UTF-8 length of the serialized input; output bytes are the UTF-8
  length of `ToolResult.content`. `timeoutMs` starts when the host receives the
  call and includes queue wait plus handler execution. Exceeding a bound fails
  closed (no silent truncation) as `RUN_FAILED` with a message that names the
  tool and the limit.

### 5.5 Event sinks

```ts
import type { FoundryEvent, WorkflowEvent, FoundryError } from "@atypica/foundry";

export type ExecutorStep =
  | "image"
  | "reap"
  | "network"
  | "proxy"
  | "agent"
  | "readiness"
  | "control"
  | "models";

export type ExecutorEvent =
  | { type: "executor.step.started"; executorID: string; step: ExecutorStep }
  | {
      type: "executor.step.completed";
      executorID: string;
      step: ExecutorStep;
      durationMs: number;
    }
  | {
      type: "executor.step.failed";
      executorID: string;
      step: ExecutorStep;
      durationMs: number;
      error: FoundryError;
    };

export type SinkScope = "run" | "workflow" | "executor";

export type SinkEvent =
  | {
      scope: "run";
      /** Always present, including a failure before `run.started`. */
      runID: string;
      /** Present when the run is a workflow step or verify run. */
      workflowID?: string;
      stepID?: string;
      parallelID?: string;
      event: FoundryEvent;
    }
  | { scope: "workflow"; event: WorkflowEvent }
  | { scope: "executor"; event: ExecutorEvent };

export interface EventSink {
  /** Stable within the plugin; unique across plugins. */
  id: string;
  /** Omitted means every scope. */
  scopes?: readonly SinkScope[];
  /** Exact `event.type` filter; omitted means every type in scope. */
  types?: readonly string[];
  /** Must not block; async work is the sink's responsibility. */
  onEvent(event: SinkEvent): void;
  /** Isolated diagnostics; a throw here is swallowed. */
  onError?(error: unknown, event: SinkEvent): void;
  /** Flush/close at `Foundry.close()`; bounded and error-isolated. */
  close?(): void | Promise<void>;
}
```

- **Run events** are the normalized `FoundryEvent` from every run, including
  workflow step runs and verifier runs. The run-scope wrapper carries `runID`
  (and workflow/step context when applicable), so a sink can attribute
  `text.delta`, tool events and even a `run.failed` that arrives before
  `run.started`; `FoundryEvent` itself is unchanged. The existing
  `Foundry.stream` subscription is unchanged; sinks are additive.
- **Delivery is in-band with the runtime.** A sink is invoked at the emission
  point that produces the event. There is no background pump: a caller that
  never consumes a `stream()` causes no run, and one that abandons the stream
  aborts the run and truncates sink delivery at the last emitted event.
  `run()` drains the stream, so it produces the complete run sequence. A sink
  that needs telemetry independent of the consumer must use `run()` or drain
  the stream. Terminal events are not synthesized on abandonment.
- **Workflow events** are `WorkflowEvent` as they exist today, including
  `step.event` wrappers. A workflow step's run is therefore visible once as a
  run event and, nested, inside its workflow event. That is not deduplicated;
  sinks choose their scope.
- **Executor events** are the boot timeline from #134. Sinks registered at
  `createFoundry` receive them when the isolated executor lazily starts.
  `ExecutorStep` is a documented starting set; new step names may be added
  without changing `apiVersion`, and sinks must tolerate unknown steps.
- #134 also adds `run.fallback` to `FoundryEvent` with
  `{ runID, from, to, error }`; sinks receive it with no contract change
  because the sink union embeds `FoundryEvent`.
- **Delivery is synchronous and in emission order per scope.** A slow sink
  delays the runtime; a sink that needs I/O must queue. A thrown sink error is
  caught and passed to `onError`; if that throws, it is discarded. A sink has
  no mutation API and cannot abort a run or change its status, output or usage.
  Events are passed by reference, not cloned or frozen: sinks are trusted code
  and must treat them as read-only. A sink that mutates a payload can affect the
  caller and other sinks, and is a plugin bug.
- **Close ordering:** `Foundry.close()` tears down the host/executor first,
  then calls each sink's `close()` in config order with a bounded timeout
  (5 s per sink) and isolates errors. `close()` is called even if no run
  started. After `close()`, no further events are delivered.
- Sinks receive sensitive data: text deltas, tool input and results, workspace
  artifacts, usage and errors. The event stream is host-side in every mode; a
  sink may export it anywhere the host can reach (§10.4).
- Sinks do not receive raw OpenCode `RawEvent`s in v1.

## 6. Mode Matrix

| Extension kind | embedded | client | isolated | Notes |
|---|---|---|---|---|
| `providerRoutes` | reject | reject | active | The host or remote server owns providers in the other modes. |
| `brokeredTools` | reject | reject | active | Embedded uses `defineTool`; client's remote server owns tools. |
| `sinks` | active | active | active | Host-side observers in every mode. |

- "Reject" means `INVALID_DESCRIPTOR` before any host or container starts, with
  `details: { plugin, section, mode }` and a message that names the supported
  mode. There is no silent no-op.
- A multi-kind package that spans modes should export per-mode factories or a
  factory option that omits unsupported sections. The first-party plugins do
  not need this: OTel is sinks-only (all modes), Vertex is routes-only and
  `http_get` is tools-only (both isolated-only).
- In isolated mode, `config.tools` stays rejected; brokered tools are declared
  through `plugins`, not through `tools`.
- `CapabilitySet` validation becomes registry-aware without breaking the public
  API: `validateCapabilities(input, options?: { knownTools?: readonly string[] })`
  keeps the built-ins as the default and accepts the configured brokered names.
  `streamWorkflow` and the run path pass the `Foundry`'s configured brokered
  names, so a step-level cap may name a brokered tool while a cap naming an
  unconfigured tool remains `INVALID_DESCRIPTOR`. `KNOWN_TOOLS` stays the
  built-in set. The manifest and guard gain a separate brokered-tool allowlist
  so these names are executable for agents that declare them, while path/shell
  rewrites do not apply to them.

## 7. Brokered Tool Transport

### 7.1 Channel

- The host listens on `broker.sock` in the executor-owned IPC directory. The
  directory is already bind-mounted at `/run/foundry` in the agent container.
- A new per-instance `brokerToken` is generated alongside the server, proxy and
  control tokens. It is mounted read-only at
  `/opt/foundry/secrets/broker-token` in the agent container and is never in the
  proxy env-file or the generated config.
- The channel reuses the control socket's security shape: the `FOUNDRY/1`
  challenge/HMAC handshake followed by `Authorization: Bearer <brokerToken>`.
- The broker starts only when at least one brokered tool is configured. With
  none, no socket and no token exist.
- Broker health is part of isolated readiness when it is active, alongside the
  guard, control socket and model checks.
- The relay/agent image gains a broker client plugin that registers the
  declared tools from a read-only manifest and forwards calls. It contains no
  tool handler and no credential.

### 7.2 Protocol

Newline-delimited JSON over the authenticated Unix socket.

- agent → host: `call { id, tool, input, sessionID }`,
  `progress { id, status }`, `cancel { id }`.
- host → agent: `progress { id, status }`, `result { id, result }`,
  `error { id, code, message, details? }`.

The host resolves the call against its own active-run map by `sessionID`; it
does not trust a claimed agent or run identity. A call whose session is not an
active run is rejected. The host then checks the tool is declared by a plugin
and in that run's effective allowlist (agent manifest intersected with the
active per-turn capability state known to the host), enforces input/response
bounds, the deadline and the per-run in-flight cap, and returns exactly one
terminal frame per call. Unknown tools, undeclared tools, malformed frames and
duplicate call IDs fail closed.

Because the agent controls the server process and can read the broker token, a
compromised agent can claim another **concurrently active** session in the same
container and borrow that run's agent/tool set. The host-side check is therefore
defense-in-depth for a cooperative model, not a boundary against a compromised
agent; the container remains the boundary (§10.3). Per-agent tokens would not
change that, because the agent can read every token mounted in its container.

### 7.3 Execution

- A handler receives `BrokeredToolContext`; `ctx.signal` aborts on caller
  abort, run budget stop, deadline, or channel loss. A handler that ignores the
  signal may continue in the background; the call is already failed.
- A successful `ToolResult` becomes `tool.completed`; a thrown/rejected handler,
  a timeout, an oversized frame or a protocol error becomes `tool.failed` with
  `RUN_FAILED`.
- Tool calls remain counted in `RunUsage.tools`. Budgets do not measure broker
  egress bytes.
- Concurrency is bounded per run (default 8 in-flight calls, hard maximum 32);
  excess calls wait for a slot up to the call deadline, then fail. This prevents
  a runaway agent from exhausting host resources.

### 7.4 Egress

`egress` is a declaration, not a boundary in v1. The handler is host code and
can use any HTTP client; core cannot intercept it. First-party handlers (for
example `http_get`, #139) enforce their own allowlist before making a request.
A future broker sidecar can enforce the same declaration at the container
network layer without changing `BrokeredTool`. Until then the threat model says
plainly that installing a brokered tool is granting the plugin's own egress
policy, not the declared one.

## 8. Validation and Resolution

`createFoundry` is authoritative; `loadFoundryConfig` mirrors the static checks
so a config fails early with a file path in the message.

- The `plugins` array is validated in order; unknown keys, empty sections,
  invalid IDs/versions and malformed entries are `INVALID_DESCRIPTOR`.
- Plugin IDs, sink IDs, brokered tool names and provider route IDs are unique
  across the whole config. Duplicates fail, including a brokered name that
  shadows a built-in or a `config.tools` entry.
- Mode/section compatibility is checked before any host or container starts.
- Provider routes are resolved against the model policy and agents; an unused
  route is inert. Missing routes/credentials for a referenced provider remain
  `MODEL_UNAVAILABLE`.
- Sinks are collected before the first run; `close()` is wired into
  `Foundry.close()` even when startup never happened.
- Resolution is deterministic and order-independent for routes (by provider ID)
  and names (by uniqueness). Sink delivery order follows config order.

## 9. Packaging and Compatibility

- Plugin packages are named `@atypica/foundry-plugin-<name>` and published
  separately. The first-party set is OpenTelemetry (#137), Vertex AI (#138) and
  `http_get` (#139).
- Core stays a single package. The first-party plugins live in
  [`atypica-uk/foundry-plugins`](https://github.com/atypica-uk/foundry-plugins),
  a small pnpm workspace of plugin packages, rather than restructuring this
  repository into workspaces. That keeps core's release cadence, release-please
  setup, CI and `pack-smoke` unchanged. The contract only requires separate npm
  packages. The core skeleton proves the peer dependency with a fixture plugin
  package under `scripts/pack-smoke/fixture`, not a production workspace.
- A plugin declares `@atypica/foundry` as a **peer dependency** in the
  compatible range and may depend on its vendor SDK normally. This keeps one
  Foundry instance/type identity and keeps vendor code out of core.
- Factories are named exports (`vertex(options)`, `otel(options)`,
  `httpGet(options)`); there is no default-export requirement and no
  package-name resolution by core.
- Plugins are ESM, `sideEffects: false`, and target the same Node floor as
  core. They must not bundle a second `@atypica/foundry`.
- `apiVersion: 1` is the contract version. Additive optional fields are
  non-breaking. Removing or renaming a field, changing a default, or changing
  delivery semantics bumps the version; core rejects unknown versions with the
  plugin ID and supported versions.
- Core exports the contract with JSDoc: `FoundryPlugin`, `definePlugin`,
  `ProviderRoute`, `ProviderAuth`, `CredentialSource`, `BrokeredTool`,
  `BrokeredToolContext`, `EventSink`, `SinkEvent`, `SinkScope`, `ExecutorEvent`,
  `ExecutorStep`, and the additive `validateCapabilities` options. Plugin
  packages import these and re-export nothing beyond their own factory.
- `SECURITY.md` and the threat model gain a plugin section; the guides gain a
  `plugins.md` page linked from the runtime and getting-started guides.

## 10. Safety Properties and Residual Risks

### 10.1 Plugins are trusted host code

Installing a plugin is running code with the caller's privileges, host
filesystem, environment, network and any credentials the plugin holds. Core
cannot sandbox it. This is the same trust decision as a custom tool or an
OpenCode plugin, and it is why the contract is imported code rather than a
package-specifier registry. Review and pin plugin packages and their
transitive dependencies.

### 10.2 Provider routes

Protected: the agent still receives only the per-instance proxy token; a route
cannot add a tool, widen a turn's capabilities, or read another provider's
credential. The proxy still restricts provider IDs, model paths and methods,
strips caller tokens and streams responses unchanged.

Residual: a plugin route can point a provider ID at a different host and use
the plugin's own credential. That is the plugin's trust, not an escalation by
the agent. A `"*"` model path makes the proxy token usable for any path under
that base URL while the run lives; prefer narrow paths. `unix:` is rejected to
avoid turning the proxy into a host-socket bridge.

### 10.3 Brokered tools

Protected: the agent container remains `--network none`; the only new interface
is the authenticated broker socket. The broker holds the credentials and the
egress policy; the agent never sees either. Against a cooperative model, the
host resolves the call to an active run and enforces that run's declared tool
allowlist and active capabilities, so the model cannot invoke an undeclared
tool. Inputs and outputs are bounded and timed.

Residual: a brokered tool is an intentional egress channel. Its input can carry
workspace content to the plugin's upstream, and its output is untrusted text
that can inject instructions into the model, exactly like `webfetch`. The
egress allowlist is not enforced against host code in v1 (§7.4); the handler is
trusted. A compromised agent controls the server and can read the broker token,
so it can claim another concurrently active session in the same container and
borrow that run's agent/tool set; it cannot reach a tool no agent in the
container declares. The host-side allowlist check is defense-in-depth, not a
boundary; the container is the boundary. A handler that ignores `signal` can
keep running after the call fails. Broker activity is not measured in bytes by
budgets.

### 10.4 Event sinks

Protected: sinks run host-side, outside the agent container, have no mutation or
abort API, and cannot widen an agent's tools. A sink failure is isolated.

Residual: events are passed by reference for performance, so a sink can mutate
a payload and affect the caller or another sink; the contract makes
non-mutation a trusted-code rule, not an enforced property. Sinks receive text
deltas, tool inputs and results, artifacts, usage and errors, which may contain
secrets. They can export that data anywhere the host can reach. A sink is
therefore a deliberate host-side egress path, independent of the model
provider, and must be trusted like any other plugin.

### 10.5 Credential refresh

Protected: tokens stay host/proxy-side and never enter the agent container or
events. A failed refresh fails affected requests closed rather than the whole
executor.

Residual: a refresh callback is host code; it must be trusted and must not log
tokens. A hung callback is bounded by the executor's refresh deadline; a
provider that rejects a still-valid token fails requests until the next
refresh.

### 10.6 Threat-model updates

Extend `docs/security/threat-model.md`:

- §2 trust boundaries: plugin code, the broker and event sinks.
- §4: update T5 (credential exposure), T7 (egress), T9 (supply chain) and T10
  (event/log leakage); add a brokered-tool response-injection note.
- §5 and §7 protected/not-protected: broker credentials/egress are protected
  from the agent; plugin code, sink exports and host-side handler egress are
  trusted.
- §6 guidance: review/pin plugins; treat brokered inputs as egress and outputs
  as untrusted; treat sinks as sensitive-data exporters.

## 11. Testing

- **Contract validation:** IDs, `apiVersion`, empty/unknown sections, duplicate
  plugin/sink/tool/provider IDs, name shadowing, malformed routes/auth/
  credentials, mode-matrix rejections, precedence with `runtime.proxy`.
- **Provider routes:** path matching, `http(s)`-only, no embedded credentials,
  static vs `getToken` sources, initial failure mapped to `MODEL_UNAVAILABLE`
  (not `RUNTIME_BOOT_FAILED`) and refresh failure (with #127), unused routes
  inert and not calling `getToken`, missing route/credential
  `MODEL_UNAVAILABLE`, no token in generated config or agent env.
- **Brokered tools:** declaration/allowlist/capability intersection, the host
  resolving the session from its active-run map and rejecting inactive/unknown
  sessions, unknown and duplicate calls, input/output/time bounds, cancellation,
  handler throw, no unhandled rejection, per-run concurrency, call counts in
  `RunUsage.tools`, guard manifest/`KNOWN_TOOLS` integration.
- **Sinks:** scope/type filters, run correlation (`runID` on every run event,
  workflow/step context), run/workflow/executor delivery, ordering, sync-only
  behavior, in-band truncation when a stream is abandoned, thrown sink isolated
  via `onError`, `close()` bounded and called on every path, no delivery after
  close, no effect on run status/usage.
- **Capabilities:** `validateCapabilities` built-ins-only by default, configured
  brokered names accepted with `knownTools`, unknown names still rejected at
  run, step and verify level.
- **Fake executor:** broker socket/token only when configured, handshake/auth,
  readiness unaffected when no brokered tools exist, teardown removes sockets.
- **Gated isolated:** a route plugin reaches a stub upstream through the proxy;
  a brokered tool succeeds, an undeclared one is denied, and the agent container
  still has no network; the credential is absent from the agent environment and
  generated config; a sink receives run/workflow/executor events.
- **Pack/docs:** `mise run pack-smoke` with a fixture plugin package to prove one
  peer `@atypica/foundry`; `mise run docs-check`; a plugin-authoring type test;
  JSDoc on all exported contract symbols.

## 12. Phasing and Child Issues

1. **This spec** and the roadmap row (§13). No product code.
2. **Core contract skeleton ([#142](https://github.com/atypica-uk/foundry/issues/142)):**
   `FoundryPlugin`, `definePlugin`, `plugins` config, validation, duplicates,
   mode matrix, sink dispatch and close, docs skeleton. Sinks work with today's
   `FoundryEvent` and `WorkflowEvent`; executor events arrive in step 3.
3. **#134:** `run.fallback`, executor step events and stable error labels;
   activates the executor sink scope.
4. **#127:** refreshing `CredentialSource`; static plugin routes can land with
   the skeleton or here. Extends `runtime.proxy.credentials`.
5. **#128:** broker socket, token, agent client, guard/manifest/capability
   integration, bounds, threat model.
6. **First-party plugins:** #138 Vertex AI (routes), #139 `http_get` (tools),
   #137 OpenTelemetry (sinks, after #134).

Dependencies: #127, #128 and #134 depend on #142; #138 depends on #142 plus #127,
because Vertex AI uses short-lived ADC access tokens and therefore needs
`getToken` (static routes alone are not enough); #139 depends on #128; #137
depends on #142 plus #134. Each step carries its own unit tests, a gated
isolated proof where relevant, guide and threat-model updates, and a
roadmap/follow-up entry for anything deferred.

## 13. Roadmap Row

Add to `docs/roadmap.md` under `Later`:

| ID | Item | Closes / source | Depends on | Size |
|----|------|-----------------|------------|------|
| F16 | Plugin contract: provider routes, brokered tools and event sinks; spec, then the core skeleton (#142) and per-kind work (#127, #128, #134), then first-party plugins (#137, #138, #139). | [#126](https://github.com/atypica-uk/foundry/issues/126); [spec](superpowers/specs/2026-12-07-plugin-contract-design.md); [plugins repo](https://github.com/atypica-uk/foundry-plugins) | — | L |

## 14. Decisions

- One `FoundryPlugin` with optional sections, imported into config; no generic
  `setup(ctx)` mutator and no core package resolution.
- Plugins are trusted host code; the agent container boundary is unchanged.
- Provider routes and brokered tools are isolated-only; sinks work in every
  mode; unsupported kinds fail loudly.
- Route precedence is built-in registry < plugin route < explicit
  `runtime.proxy`; duplicate plugin routes are invalid; `unix:` is rejected.
- Credentials are static strings or host-side `getToken` sources; static OAuth
  blobs stay rejected; refresh mechanics belong to #127.
- Brokered tool handlers run host-side in v1; the egress declaration is not
  enforced against host code, and a sidecar is a future hardening.
- Brokered tools must be declared in `tools` and are filtered by capabilities;
  names cannot shadow built-ins or custom tools.
- Sinks are synchronous, scope-filtered, observer-only, cannot fail a run, and
  get a bounded `close()`. Delivery is in-band with the runtime; an abandoned
  stream truncates delivery, and events are passed by reference with
  non-mutation as a trusted-code rule.
- The broker resolves calls through the host's active-run map, not a claimed
  agent identity; a compromised agent can borrow another active session in the
  same container, which is accepted as defense-in-depth, not a boundary.
- `validateCapabilities` gains an optional `knownTools` argument so workflow and
  run capabilities can name configured brokered tools without a breaking
  change.
- `apiVersion: 1` is the contract version; additive changes are non-breaking.
- Core keeps zero vendor dependencies; plugins carry their own SDKs via a peer
  dependency on `@atypica/foundry`. First-party plugins live in
  [`atypica-uk/foundry-plugins`](https://github.com/atypica-uk/foundry-plugins);
  core stays a single package.
