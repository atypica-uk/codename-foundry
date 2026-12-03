[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / streamWorkflow

# Function: streamWorkflow()

> **streamWorkflow**(`foundry`, `workflow`, `input`): `AsyncIterable`\<[`WorkflowEvent`](../type-aliases/WorkflowEvent.md)\>

Streams a workflow's canonical events.

Re-validates the descriptor at entry, so an invalid or raw descriptor throws
`FoundryError("INVALID_DESCRIPTOR")` instead of yielding `workflow.failed`.

## Parameters

### foundry

[`Foundry`](../interfaces/Foundry.md)

### workflow

[`WorkflowDescriptor`](../interfaces/WorkflowDescriptor.md)

### input

[`WorkflowInput`](../interfaces/WorkflowInput.md)

## Returns

`AsyncIterable`\<[`WorkflowEvent`](../type-aliases/WorkflowEvent.md)\>
