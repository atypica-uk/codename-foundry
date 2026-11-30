[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / FoundryEvent

# Type Alias: FoundryEvent

> **FoundryEvent**: \{ `agentID`: `string`; `runID`: `string`; `sessionID`: `string`; `type`: `"run.started"`; \} \| \{ `text`: `string`; `type`: `"text.delta"`; \} \| \{ `input`: [`Json`](Json.md); `tool`: `string`; `type`: `"tool.started"`; \} \| \{ `result`: `ToolResultLike`; `tool`: `string`; `type`: `"tool.completed"`; \} \| \{ `error`: [`FoundryError`](../classes/FoundryError.md); `tool`: `string`; `type`: `"tool.failed"`; \} \| \{ `result`: [`RunResult`](../interfaces/RunResult.md); `type`: `"run.completed"`; \} \| \{ `error`: [`FoundryError`](../classes/FoundryError.md); `type`: `"run.failed"`; \}

Defined in: [src/runtime/events.ts:42](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/runtime/events.ts#L42)

The canonical stream of run events (text deltas, tool activity, terminal result).
