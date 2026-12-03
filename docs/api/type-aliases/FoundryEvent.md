[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / FoundryEvent

# Type Alias: FoundryEvent

> **FoundryEvent**: \{ `agentID`: `string`; `runID`: `string`; `sessionID`: `string`; `type`: `"run.started"`; \} \| \{ `attempt`: `number`; `delayMs`: `number`; `error`: [`FoundryError`](../classes/FoundryError.md); `model`: [`ConcreteModel`](ConcreteModel.md); `runID`: `string`; `type`: `"run.retrying"`; \} \| \{ `text`: `string`; `type`: `"text.delta"`; \} \| \{ `input`: [`Json`](Json.md); `tool`: `string`; `type`: `"tool.started"`; \} \| \{ `result`: `ToolResultLike`; `tool`: `string`; `type`: `"tool.completed"`; \} \| \{ `error`: [`FoundryError`](../classes/FoundryError.md); `tool`: `string`; `type`: `"tool.failed"`; \} \| \{ `result`: [`RunResult`](../interfaces/RunResult.md); `type`: `"run.completed"`; \} \| \{ `error`: [`FoundryError`](../classes/FoundryError.md); `type`: `"run.failed"`; `usage`: [`RunUsage`](../interfaces/RunUsage.md); \}

The canonical stream of run events (text deltas, tool activity, terminal result).

## Type declaration

\{ `agentID`: `string`; `runID`: `string`; `sessionID`: `string`; `type`: `"run.started"`; \}

### agentID

> **agentID**: `string`

### runID

> **runID**: `string`

### sessionID

> **sessionID**: `string`

### type

> **type**: `"run.started"`

\{ `attempt`: `number`; `delayMs`: `number`; `error`: [`FoundryError`](../classes/FoundryError.md); `model`: [`ConcreteModel`](ConcreteModel.md); `runID`: `string`; `type`: `"run.retrying"`; \}

### attempt

> **attempt**: `number`

### delayMs

> **delayMs**: `number`

### error

> **error**: [`FoundryError`](../classes/FoundryError.md)

### model

> **model**: [`ConcreteModel`](ConcreteModel.md)

### runID

> **runID**: `string`

### type

> **type**: `"run.retrying"`

\{ `text`: `string`; `type`: `"text.delta"`; \}

### text

> **text**: `string`

### type

> **type**: `"text.delta"`

\{ `input`: [`Json`](Json.md); `tool`: `string`; `type`: `"tool.started"`; \}

### input

> **input**: [`Json`](Json.md)

### tool

> **tool**: `string`

### type

> **type**: `"tool.started"`

\{ `result`: `ToolResultLike`; `tool`: `string`; `type`: `"tool.completed"`; \}

### result

> **result**: `ToolResultLike`

### tool

> **tool**: `string`

### type

> **type**: `"tool.completed"`

\{ `error`: [`FoundryError`](../classes/FoundryError.md); `tool`: `string`; `type`: `"tool.failed"`; \}

### error

> **error**: [`FoundryError`](../classes/FoundryError.md)

### tool

> **tool**: `string`

### type

> **type**: `"tool.failed"`

\{ `result`: [`RunResult`](../interfaces/RunResult.md); `type`: `"run.completed"`; \}

### result

> **result**: [`RunResult`](../interfaces/RunResult.md)

### type

> **type**: `"run.completed"`

\{ `error`: [`FoundryError`](../classes/FoundryError.md); `type`: `"run.failed"`; `usage`: [`RunUsage`](../interfaces/RunUsage.md); \}

### error

> **error**: [`FoundryError`](../classes/FoundryError.md)

### type

> **type**: `"run.failed"`

### usage?

> `optional` **usage**: [`RunUsage`](../interfaces/RunUsage.md)
