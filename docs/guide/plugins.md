# Plugins

Plugins are host-side extensions declared in `foundry.config.ts`. They are
imported like any other module and run in the Foundry process with the caller's
privileges. The contract is defined in the
[plugin contract design](../superpowers/specs/2026-12-07-plugin-contract-design.md).

The contract has three kinds:

| Kind | Status | Runtime |
|---|---|---|
| Event sinks | Available | Embedded, client and isolated |
| Provider routes | Available | Isolated only |
| Brokered tools | Reserved for [#128](https://github.com/atypica-uk/foundry/issues/128) | Isolated only |

Provider routes are active in isolated mode and accept a static key or a
host-side `getToken` credential source. Brokered tools are typed and validated
today, but isolated mode rejects them with `INVALID_DESCRIPTOR` until #128 lands.
They are never silently ignored.

## Declaring a plugin

```ts
import { defineConfig, definePlugin } from "@atypica/foundry";

const metrics = definePlugin({
  id: "atypica.metrics",
  apiVersion: 1,
  sinks: [
    {
      id: "runs",
      scopes: ["run"],
      onEvent(event) {
        if (event.scope !== "run") return;
        if (event.event.type === "run.completed") {
          console.log(event.runID, event.event.result.status);
        }
      },
    },
  ],
});

export default defineConfig({
  modelPolicy,
  agents: "./agents",
  plugins: [metrics],
});
```

A plugin id matches `^[a-z0-9][a-z0-9._-]*$` and is unique across the config.
`apiVersion` is the literal `1`. A plugin must declare at least one non-empty
section; unknown keys are rejected. A plugin package should declare
`@atypica/foundry` as a **peer dependency** so the host has one Foundry
instance.

## Mode matrix

`scopes` defaults to every scope; `types` is an optional exact filter on the
outer event type.

| Extension kind | Embedded | Client | Isolated |
|---|---|---|---|
| `sinks` | yes | yes | yes |
| `providerRoutes` | rejected | rejected | yes |
| `brokeredTools` | rejected | rejected | reserved |

An unsupported kind fails at `createFoundry`/config load with
`INVALID_DESCRIPTOR` and `details: { plugin, section, mode }`, before any host
or container starts. A package that spans modes should export separate factories
or an option that omits the unsupported sections.

## Event sinks

A sink is a synchronous, observer-only subscriber:

```ts
type SinkScope = "run" | "workflow" | "executor";

type SinkEvent =
  | {
      scope: "run";
      runID: string;
      workflowID?: string;
      stepID?: string;
      parallelID?: string;
      event: FoundryEvent;
    }
  | { scope: "workflow"; event: WorkflowEvent }
  | { scope: "executor"; event: ExecutorEvent };

interface EventSink {
  id: string;
  scopes?: readonly SinkScope[];
  types?: readonly string[];
  onEvent(event: SinkEvent): void;
  onError?(error: unknown, event: SinkEvent): void;
  close?(): void | Promise<void>;
}
```

- **Delivery is in-band.** Sinks receive events where the runtime emits them;
  there is no background pump. A caller that abandons a `stream()` aborts the
  run and truncates sink delivery. `run()` drains the stream, so it delivers the
  complete run sequence.
- **Run events carry `runID`** on every event, plus `workflowID`, `stepID` and
  `parallelID` when the run is a workflow step, verifier run or parallel branch.
  This makes deltas and tool events attributable under concurrent runs.
- **Workflow and executor scopes** are separate; a workflow step's run appears
  once as a run event and, nested, inside its `step.event` workflow event. That
  is intentional and not deduplicated. The executor scope receives the isolated
  boot-step events described in the [runtime guide](runtime.md#executor-events).
- **A sink cannot fail a run.** A throw is passed to `onError`; a throw there is
  swallowed, and later sinks still receive the event. Sinks have no API to
  change a run's status, output or usage. Events are passed by reference, so
  treating them as read-only is a trusted-code rule.
- **`close()` is bounded.** `Foundry.close()` tears down the host/executor
  first, then closes sinks in config order with a 5 s per-sink timeout. Errors
  are isolated, no event is delivered after close, and repeated closes are
  idempotent.

Sinks receive text deltas, tool input and results, workspace artifacts, usage
and errors. They run in the host process in every mode and can export that data
anywhere the host can reach. Treat a plugin as trusted code and a sink as a
deliberate export path.

## Capabilities and brokered tools

`validateCapabilities` accepts an additive `knownTools` list so configured
brokered tool names can appear in a run or step capability set:

```ts
validateCapabilities({ tools: ["lookup"] }, { knownTools: ["lookup"] });
```

Without `knownTools`, the same name is `INVALID_DESCRIPTOR`. This API is ready
for the brokered-tool work in #128; the built-in `KNOWN_TOOLS` set is unchanged.

## See also

- [Plugin contract design](../superpowers/specs/2026-12-07-plugin-contract-design.md)
- [API reference: `definePlugin`](../api/functions/definePlugin.md)
- [API reference: `FoundryPlugin`](../api/interfaces/FoundryPlugin.md)
- [API reference: `EventSink`](../api/interfaces/EventSink.md)
- [Runtime](runtime.md) — modes, events and security boundaries
- [Threat model](../security/threat-model.md)
