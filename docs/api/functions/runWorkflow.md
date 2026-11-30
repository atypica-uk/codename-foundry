[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / runWorkflow

# Function: runWorkflow()

> **runWorkflow**(`foundry`, `workflow`, `input`): `Promise`\<[`WorkflowResult`](../interfaces/WorkflowResult.md)\>

Defined in: [src/orchestration/run.ts:340](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/run.ts#L340)

Runs a workflow and resolves the final `WorkflowResult` (throws `WorkflowError` on failure).

## Parameters

### foundry

[`Foundry`](../interfaces/Foundry.md)

### workflow

[`WorkflowDescriptor`](../interfaces/WorkflowDescriptor.md)

### input

[`WorkflowInput`](../interfaces/WorkflowInput.md)

## Returns

`Promise`\<[`WorkflowResult`](../interfaces/WorkflowResult.md)\>
