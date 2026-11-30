[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / streamWorkflow

# Function: streamWorkflow()

> **streamWorkflow**(`foundry`, `workflow`, `input`): `AsyncIterable`\<[`WorkflowEvent`](../type-aliases/WorkflowEvent.md)\>

Defined in: [src/orchestration/run.ts:225](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/run.ts#L225)

Streams a workflow's canonical events.

## Parameters

### foundry

[`Foundry`](../interfaces/Foundry.md)

### workflow

[`WorkflowDescriptor`](../interfaces/WorkflowDescriptor.md)

### input

[`WorkflowInput`](../interfaces/WorkflowInput.md)

## Returns

`AsyncIterable`\<[`WorkflowEvent`](../type-aliases/WorkflowEvent.md)\>
