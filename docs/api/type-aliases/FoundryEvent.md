[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / FoundryEvent

# Type Alias: FoundryEvent

> **FoundryEvent** = \{ `agentID`: `string`; `runID`: `string`; `sessionID`: `string`; `type`: `"run.started"`; \} \| \{ `attempt`: `number`; `delayMs`: `number`; `error`: [`FoundryError`](../classes/FoundryError.md); `model`: [`ConcreteModel`](ConcreteModel.md); `runID`: `string`; `type`: `"run.retrying"`; \} \| \{ `text`: `string`; `type`: `"text.delta"`; \} \| \{ `input`: [`Json`](Json.md); `tool`: `string`; `type`: `"tool.started"`; \} \| \{ `result`: `ToolResultLike`; `tool`: `string`; `type`: `"tool.completed"`; \} \| \{ `error`: [`FoundryError`](../classes/FoundryError.md); `tool`: `string`; `type`: `"tool.failed"`; \} \| \{ `result`: [`RunResult`](../interfaces/RunResult.md); `type`: `"run.completed"`; \} \| \{ `error`: [`FoundryError`](../classes/FoundryError.md); `type`: `"run.failed"`; `usage?`: [`RunUsage`](../interfaces/RunUsage.md); \}

The canonical stream of run events (text deltas, tool activity, terminal result).

## Union Members

### Type Literal

\{ `agentID`: `string`; `runID`: `string`; `sessionID`: `string`; `type`: `"run.started"`; \}

***

### Type Literal

\{ `attempt`: `number`; `delayMs`: `number`; `error`: [`FoundryError`](../classes/FoundryError.md); `model`: [`ConcreteModel`](ConcreteModel.md); `runID`: `string`; `type`: `"run.retrying"`; \}

A transient failure is being retried, or an unavailable model is being replaced.

***

### Type Literal

\{ `text`: `string`; `type`: `"text.delta"`; \}

***

### Type Literal

\{ `input`: [`Json`](Json.md); `tool`: `string`; `type`: `"tool.started"`; \}

***

### Type Literal

\{ `result`: `ToolResultLike`; `tool`: `string`; `type`: `"tool.completed"`; \}

***

### Type Literal

\{ `error`: [`FoundryError`](../classes/FoundryError.md); `tool`: `string`; `type`: `"tool.failed"`; \}

***

### Type Literal

\{ `result`: [`RunResult`](../interfaces/RunResult.md); `type`: `"run.completed"`; \}

***

### Type Literal

\{ `error`: [`FoundryError`](../classes/FoundryError.md); `type`: `"run.failed"`; `usage?`: [`RunUsage`](../interfaces/RunUsage.md); \}
