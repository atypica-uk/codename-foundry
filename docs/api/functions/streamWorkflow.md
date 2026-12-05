[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / streamWorkflow

# Function: streamWorkflow()

> **streamWorkflow**(`foundry`, `workflow`, `input`): `AsyncIterable`\<[`WorkflowEvent`](../type-aliases/WorkflowEvent.md)\>

Streams a workflow's canonical events.

Re-validates the descriptor and the workflow budget at entry, so an invalid
or raw descriptor throws `FoundryError("INVALID_DESCRIPTOR")` before
`workflow.started` instead of yielding `workflow.failed`.

In client mode a workflow containing a command node throws
`INVALID_DESCRIPTOR` before `workflow.started`, even when its `when`
predicate is false.

## Parameters

### foundry

[`Foundry`](../interfaces/Foundry.md)

### workflow

[`WorkflowDescriptor`](../interfaces/WorkflowDescriptor.md)

### input

[`WorkflowInput`](../interfaces/WorkflowInput.md)

## Returns

`AsyncIterable`\<[`WorkflowEvent`](../type-aliases/WorkflowEvent.md)\>
