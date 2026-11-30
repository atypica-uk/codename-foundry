[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / LoopDescriptor

# Interface: LoopDescriptor

Defined in: [src/orchestration/workflow.ts:33](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/workflow.ts#L33)

A loop node: repeats its steps until `until` returns true (bounded by `maxIterations`).

## Properties

### id

> **id**: `string`

Defined in: [src/orchestration/workflow.ts:35](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/workflow.ts#L35)

***

### maxIterations

> **maxIterations**: `number`

Defined in: [src/orchestration/workflow.ts:37](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/workflow.ts#L37)

***

### steps

> **steps**: [`StepDescriptor`](StepDescriptor.md)[]

Defined in: [src/orchestration/workflow.ts:38](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/workflow.ts#L38)

***

### type

> **type**: `"loop"`

Defined in: [src/orchestration/workflow.ts:34](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/workflow.ts#L34)

***

### until()

> **until**: (`ctx`) => `boolean`

Defined in: [src/orchestration/workflow.ts:36](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/workflow.ts#L36)

#### Parameters

##### ctx

[`WorkflowContext`](WorkflowContext.md)

#### Returns

`boolean`
