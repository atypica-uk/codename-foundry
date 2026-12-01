# Runtime

The runtime is the thin layer that connects your descriptors to
[OpenCode](https://opencode.ai/docs/). `createFoundry` builds a `Foundry` handle
from a `FoundryConfig` and boots an OpenCode host lazily on the first run.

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
own agents and tools, so the agent id you run must exist there. Embedded remains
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

## The event stream

Every run is observable through `FoundryEvent`, yielded by `foundry.stream`:

```ts
type FoundryEvent =
  | { type: "run.started"; runID: string; agentID: string; sessionID: string }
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

## Errors

All failures across the foundation normalize to a single `FoundryError` with a
`code`, a `message`, optional `details`, and a `retryable` flag:

| Code | Meaning |
| --- | --- |
| `INVALID_DESCRIPTOR` | A descriptor (`defineAgent`, `defineTool`, `defineModelPolicy`, `defineWorkflow`, …) failed validation. |
| `UNKNOWN_AGENT` | A run or step referenced an agent id that isn't registered. |
| `RUNTIME_BOOT_FAILED` | The OpenCode host failed to start (for example, the embedded SDK failed to initialise, or client mode could not reach its server). |
| `RUN_FAILED` | A run failed during execution. |
| `ARTIFACT_VALIDATION_FAILED` | A step's output was not valid structured JSON or did not satisfy its artifact schema; the message names the failing field when schema validation fails. |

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
that fails surfaces `run.failed` / throws the normalized `FoundryError`.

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
