# Runtime

The runtime is the thin layer that connects your descriptors to
[OpenCode](https://opencode.ai/docs/). `createFoundry` builds a `Foundry` handle
from a `FoundryConfig` and boots an OpenCode host lazily on the first run.

> **Security:** the embedded host runs with your process's filesystem,
> environment and credentials, and agents default to allow-all permissions
> when none are set. Foundry is not a sandbox. Read the
> [threat model](../security/threat-model.md) before running it against a
> repository you do not control.

## Connection modes

`FoundryConfig.runtime` selects how the foundation talks to OpenCode:

```ts
type RuntimeOptions =
  | { mode: "embedded" }                                              // default
  | { mode: "client"; baseURL: string; headers?: Record<string, string> };
```

**Embedded (default).** The host runs in-process via `@opencode/sdk`. This is
the supported mode: the bridge plugin is installed, your agents/tools/model
policy are registered, and runs execute against the local host. Omit `runtime`
or pass `{ mode: "embedded" }`:

```ts
const foundry = await createFoundry({ modelPolicy, agents: [agent] });
```

**Client.** Connect to an external OpenCode server via `@opencode/client` (an
optional peer dependency). Pass `{ mode: "client", baseURL, headers? }`; the
foundation adapts the client's session/event surface onto the runtime. In client
mode the bridge plugin is **not** installed locally — the remote server owns its
own agents and tools, so the agent id you run must exist there, and the local
descriptor's `tools` and `permissions` are ignored. The local model policy is
still used for `switchModel`. Embedded remains
the default. Install `@opencode/client` to use this mode; if it is missing or the
server cannot be reached, boot fails with a `FoundryError` code
`RUNTIME_BOOT_FAILED`.

## Requirements and providers

- **Node ≥ 24.** The embedded host uses the SDK's `await using` support.
- Provider connectivity is owned by OpenCode; the foundation never talks to
  providers directly. Providers such as OpenAI, Anthropic, OpenRouter, and
  Ollama are configured through OpenCode, and you select one per tier by its
  provider ID in the `ModelPolicy` (for example `anthropic`, `openrouter`,
  `ollama`).
- Provider authentication is handled by OpenCode. In practice you supply the
  provider's key in the environment — for example `OPENROUTER_API_KEY` — or via
  your existing OpenCode login.

```ts
const modelPolicy = defineModelPolicy({
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "some/model" },
  },
  defaultTier: "balanced",
});
```

Each tier is either one `{ providerID, modelID }` pair or an ordered array of
them; the array must not be empty. An agent that targets a tier inherits its
order — see [Model tiers and fallback](#model-tiers-and-fallback).

## The event stream

Every run is observable through `FoundryEvent`, yielded by `foundry.stream`:

```ts
type FoundryEvent =
  | { type: "run.started"; runID: string; agentID: string; sessionID: string }
  | {
      type: "run.retrying";
      runID: string;
      attempt: number;
      model: ConcreteModel;
      delayMs: number;
      error: FoundryError;
    }
  | { type: "text.delta"; text: string }
  | { type: "tool.started"; tool: string; input: Json }
  | { type: "tool.completed"; tool: string; result: { content: string; isError?: boolean } }
  | { type: "tool.failed"; tool: string; error: FoundryError }
  | { type: "run.completed"; result: RunResult }
  | { type: "run.failed"; error: FoundryError };
```

```ts
for await (const event of foundry.stream("assistant", { prompt: "Say hello." })) {
  if (event.type === "text.delta") process.stdout.write(event.text);
}
```

`foundry.run` is the convenience wrapper: it drains the same stream and resolves
the terminal `RunResult`, throwing the `FoundryError` from `run.failed` on
failure. `RunResult` carries `runID`, `sessionID`, the assembled `output`, a
`status` of `"completed" | "aborted" | "failed"`, optional `usage`, and an
optional `error`.

Workflows wrap these events: each agent event arrives inside a `step.event`
whose `event` field is a `FoundryEvent`. See [Workflows](workflows.md).

`run.started` is emitted once per run, after the first successful preparation;
its `sessionID` is the first session. A retry or fallback can replace that
session, so `run.completed` reports the session of the attempt the run ends on
(`result.sessionID`), normally the final one. If an abort lands during backoff,
that session is the just-failed attempt's, which has already been removed. A
`run.retrying` event is emitted just before the next attempt — after the
backoff sleep for a retry, or immediately with a `delayMs` of `0` for a
fallback. It names the attempt about to start, the model it will use, the delay
already waited, and the error that triggered it; it carries no session ID,
because the session may have changed.

## How a run ends

OpenCode's execution events are authoritative for whether a run succeeded,
failed, or was interrupted; `sessions.wait()` is only a hint that the host has
finished. The runtime subscribes to events **before** prompting, so a terminal
event cannot slip through the gap between admission and streaming.

After `prompt` resolves, the runtime starts `sessions.wait()` with a rejection
handler (a late rejection is not unhandled) while keeping one pending event
read. When `wait` resolves or rejects, a 250 ms legacy deadline starts. When
that deadline expires, a 5 s silence window replaces it if any
`session.execution.*` event has been seen (the host reports executions). An
active legacy stream that delivered an event within the last 250 ms completes
at the deadline instead; a quiet legacy stream also gets the 5 s window. Once
the window is in force, any further event for the run's session restarts it.

The terminal events are the first `session.execution.succeeded` (completed),
`session.execution.failed` (failed, using its `data.error` structured error),
and `session.execution.interrupted` (aborted). `session.execution.started` is
not terminal. If the stream ends — the iterator is done or the 5 s silence
elapses — after at least one execution event but without a terminal one, the
run **fails closed** with `RUN_FAILED` ("runtime ended without a terminal
execution event") rather than reporting an empty success. A stream that never
emitted an execution event is treated as a legacy host and completes. An
aborted signal or an interrupted event reports `status: "aborted"`.

On exit the runtime aborts the run's event subscription, so a pending read is
abandoned rather than awaited.

## Model tiers and fallback

A tier holds one model or an ordered list of fallbacks:

```ts
type TierModels = ConcreteModel | ConcreteModel[];
```

`defineModelPolicy` accepts either form and rejects an empty array as
`INVALID_DESCRIPTOR`. `resolveModels(ref, policy)` returns the ordered
`ConcreteModel[]` for an agent's ref (or the default tier); `resolveModel`
keeps its signature and returns the first candidate.

```ts
const modelPolicy = defineModelPolicy({
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: [
      { providerID: "anthropic", modelID: "claude-sonnet-4" },
      { providerID: "openrouter", modelID: "some/model" },
    ],
    powerful: { providerID: "openrouter", modelID: "some/model" },
  },
  defaultTier: "balanced",
});

resolveModels({ tier: "balanced" }, modelPolicy); // both balanced models, in order
resolveModel({ tier: "balanced" }, modelPolicy);  // { providerID: "anthropic", modelID: "claude-sonnet-4" }
```

## Retries and fallback

A run resolves its candidate list once. Each candidate gets up to
`retry.attempts` attempts (default `3`, including the first). An attempt has a
prepare phase (create a session if the caller did not supply one, then switch
agent and model) and a run phase (prompt and stream until a terminal event).

- **Prepare failure.** Without a caller session, a `model_unavailable` error
  moves to the next candidate; anything else fails the run.
- **Run failure before any `text.delta` or tool event.** A `model_unavailable`
  error moves to the next candidate and resets the attempt count. A `retryable`
  error with attempts remaining waits for the backoff and retries the same
  model. Anything else fails the run.
- **Failure after progress.** Once text or tool activity has been emitted, the
  failure is final: there is no retry or fallback, which avoids duplicating
  output.
- **Session cleanup.** Sessions the runtime created for failed prepare or run
  attempts are removed best-effort; caller-supplied sessions are never removed.
- **Exhaustion.** Running out of candidates or attempts fails the run.

Passing `RunInput.sessionID` opts out of resilience: the run makes exactly one
attempt on that session, with no retry, fallback, or session removal. The caller
owns that session's lifecycle.

Retries back off exponentially as
`min(baseDelayMs * 2^(failedAttempt - 1), maxDelayMs)`. The defaults are
`attempts: 3`, `baseDelayMs: 250`, and `maxDelayMs: 5_000`; override them with
the partial `retry` config on `createFoundry`:

```ts
const foundry = await createFoundry({
  modelPolicy,
  agents: [agent],
  retry: { attempts: 5, baseDelayMs: 100, maxDelayMs: 2_000 },
});
```

Values are validated when the foundry is created: `attempts` must be a positive
integer and the delays must be non-negative, otherwise `INVALID_DESCRIPTOR`
is thrown. Aborting during the backoff sleep ends the run as an aborted
`run.completed` and emits no `run.retrying` event. A prepare-phase fallback can
emit `run.retrying` before `run.started`, because `run.started` waits for the
first successful preparation.

When a run finally fails, its `FoundryError` carries
`details: { attempts, models }`. `attempts` is the number of attempts made on
the last model, and `models` lists every model actually tried, in order, as
`{ providerID, modelID }` objects. These details replace any details the
underlying error carried.

## The first-run model check

After the host exists and before the first run in a directory, the runtime calls
the host's model list once and compares it with every configured model: all
entries of every tier (not just the default) and every explicit
`{ providerID, modelID }` override on a catalog agent. A missing model fails the
run before `run.started` with `MODEL_UNAVAILABLE` (kind `environment`) and
`details.missing` naming the unknown models; no session is created. Successful
checks are cached per directory; failures are not, so a fixed configuration is
checked again on the next run.

The check is skipped, without caching, when:

- `validateModels: false` is set on `createFoundry`;
- the host does not expose `models.list`;
- the caller supplied `RunInput.sessionID`;
- `models.list` throws or is aborted;
- the list is empty — a cold embedded host returns no models until its
  asynchronous models.dev refresh completes, so empty means "unknown", not
  "everything is missing".

A non-empty list is authoritative even while cold: a partial list from a host
whose models.dev refresh is still running can falsely report configured models
as missing before that refresh finishes, failing the run before `run.started`.
Only an entirely empty list is treated as unknown. `validateModels: false` is
the escape hatch.

The list call receives the run's signal, so aborting the run aborts the check.
The check has no internal timeout: without a signal, a hung list call blocks the
first run until it returns. Interactive callers should pass a `signal`, for
example one driven by their own timeout.

## Errors

All failures across the foundation normalize to a single `FoundryError` with a
`code`, a `message`, optional `details`, a `kind`, and a `retryable` flag:

| Code | Meaning |
| --- | --- |
| `INVALID_DESCRIPTOR` | A descriptor (`defineAgent`, `defineTool`, `defineModelPolicy`, `defineWorkflow`, …) or the retry config failed validation. |
| `UNKNOWN_AGENT` | A run or step referenced an agent id that isn't registered. |
| `RUNTIME_BOOT_FAILED` | The OpenCode host failed to start (for example, the embedded SDK failed to initialise, or client mode could not reach its server). |
| `RUN_FAILED` | A run failed during execution. |
| `MODEL_UNAVAILABLE` | A configured or resolved model is unavailable: an unknown model at the first-run check, or a failure classified as `model_unavailable`. |
| `ARTIFACT_VALIDATION_FAILED` | A step's output was not valid structured JSON or did not satisfy its artifact schema; the message names the failing field when schema validation fails. |

`kind` is the disposition the resilience layer uses:

- `environment` — fail fast. The run is not retried or failed over. This is the
  default and covers authentication, other client errors, aborts, and unknown
  causes.
- `retryable` — a transient failure. Before any output, the run backs off and
  retries the same model.
- `model_unavailable` — the model cannot serve the run. Before any output, the
  run moves to the next candidate.

`retryable` is `true` exactly for kind `retryable` unless set explicitly, and
setting `retryable: true` without a kind implies kind `retryable`. A classified
failure — including a preparation failure — uses code `MODEL_UNAVAILABLE` when
its kind is `model_unavailable` and `RUN_FAILED` otherwise. Boot and
unknown-agent failures keep `RUNTIME_BOOT_FAILED` and `UNKNOWN_AGENT`,
respectively. `WorkflowError` and the orchestration step wrapper preserve `kind`
and `retryable`.

`classifyRunError(value)` accepts `Error`s, structured event errors, and unknown
values, reading `message`, `type`, `status`, `response.body`, `detail`,
`reason`, and the cause chain. Classification priority is:

1. `AbortError` → `environment`.
2. HTTP status 408, 425, 429, or any 5xx → `retryable`. The numeric `status`
   field wins; only when it is absent is the first 4xx/5xx code in `detail`,
   `response.body`, or `message` used.
3. HTTP status 401 or 403 → `environment` (authentication is never retried or
   failed over).
4. A `message`, `type`, `detail`, or response body where the word `model`
   appears within 64 characters of "not found", "unknown", "unavailable",
   "does not exist", or "no such"; or where "unknown", "no such", or "missing"
   appears before `model`; or where "no route" appears before `model` →
   `model_unavailable`. This covers the host's 400 `"Upstream request failed:
   Model is unavailable."` and 404 model errors.
5. Any other 4xx status → `environment`.
6. Reason `Transport` or `MalformedResponse` → `retryable`.
7. A transient phrase — timeout, timed out, rate limit, retry later, fetch
   failed, socket hang up,
   `ECONNRESET`/`ECONNREFUSED`/`ETIMEDOUT`/`ENOTFOUND`/`ENETUNREACH`/`EAI_AGAIN`,
   `UND_ERR_*` → `retryable`.
8. Otherwise → `environment`.

Explicit statuses are checked before phrase matching, and model phrases before
the generic 4xx rule, so a 401 that also mentions a timeout is not retried while
a 400 model-unavailable still falls back. An existing `FoundryError` passes
through `classifyRunError` unchanged.

Use `isFoundryError(value)` to narrow an unknown caught value. Workflow failures
are surfaced as `WorkflowError`, a `FoundryError` subclass that adds the failing
`stepID` when known.

```ts
import { FoundryError, isFoundryError } from "@foundry/core";

try {
  await foundry.run("assistant", { prompt: "…" });
} catch (error) {
  if (isFoundryError(error)) console.error(error.code, error.message);
  else throw error;
}
```

## Cancellation

Both `RunInput` and `WorkflowInput` accept a `signal: AbortSignal`, threaded to
the host and to every agent run. Aborting cancels in-flight work; a run that was
cancelled resolves with `status: "aborted"` rather than throwing, and a run
that fails surfaces `run.failed` / throws the normalized `FoundryError`. The
same signal bounds the first-run model check and interrupts a retry backoff.

```ts
const controller = new AbortController();
setTimeout(() => controller.abort(), 5_000);

const result = await foundry.run("assistant", {
  prompt: "…",
  signal: controller.signal,
});
```

## See also

- [API reference: `createFoundry`](../api/functions/createFoundry.md)
- [API reference: `FoundryConfig`](../api/interfaces/FoundryConfig.md)
- [API reference: `FoundryEvent`](../api/type-aliases/FoundryEvent.md)
- [API reference: `FoundryError`](../api/classes/FoundryError.md)
- [API reference: `FoundryErrorKind`](../api/type-aliases/FoundryErrorKind.md)
- [API reference: `resolveModels`](../api/functions/resolveModels.md)
- [API reference: `classifyRunError`](../api/functions/classifyRunError.md)
