[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / SinkEvent

# Type Alias: SinkEvent

> **SinkEvent** = \{ `event`: [`FoundryEvent`](FoundryEvent.md); `parallelID?`: `string`; `runID`: `string`; `scope`: `"run"`; `stepID?`: `string`; `workflowID?`: `string`; \} \| \{ `event`: [`WorkflowEvent`](WorkflowEvent.md); `scope`: `"workflow"`; \} \| \{ `event`: [`ExecutorEvent`](ExecutorEvent.md); `scope`: `"executor"`; \}

One event delivered to a plugin sink.

## Union Members

### Type Literal

\{ `event`: [`FoundryEvent`](FoundryEvent.md); `parallelID?`: `string`; `runID`: `string`; `scope`: `"run"`; `stepID?`: `string`; `workflowID?`: `string`; \}

#### event

> **event**: [`FoundryEvent`](FoundryEvent.md)

#### parallelID?

> `optional` **parallelID?**: `string`

#### runID

> **runID**: `string`

Always present, including a failure before `run.started`.

#### scope

> **scope**: `"run"`

#### stepID?

> `optional` **stepID?**: `string`

#### workflowID?

> `optional` **workflowID?**: `string`

Present when the run is a workflow step or verify run.

***

### Type Literal

\{ `event`: [`WorkflowEvent`](WorkflowEvent.md); `scope`: `"workflow"`; \}

***

### Type Literal

\{ `event`: [`ExecutorEvent`](ExecutorEvent.md); `scope`: `"executor"`; \}
