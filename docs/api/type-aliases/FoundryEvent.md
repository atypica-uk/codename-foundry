[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / FoundryEvent

# Type Alias: FoundryEvent

> **FoundryEvent**: \{ `agentID`: `string`; `runID`: `string`; `sessionID`: `string`; `type`: `"run.started"`; \} \| \{ `text`: `string`; `type`: `"text.delta"`; \} \| \{ `input`: [`Json`](Json.md); `tool`: `string`; `type`: `"tool.started"`; \} \| \{ `result`: `ToolResultLike`; `tool`: `string`; `type`: `"tool.completed"`; \} \| \{ `error`: [`FoundryError`](../classes/FoundryError.md); `tool`: `string`; `type`: `"tool.failed"`; \} \| \{ `result`: [`RunResult`](../interfaces/RunResult.md); `type`: `"run.completed"`; \} \| \{ `error`: [`FoundryError`](../classes/FoundryError.md); `type`: `"run.failed"`; \}

The canonical stream of run events (text deltas, tool activity, terminal result).
