[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / LoopDescriptor

# Interface: LoopDescriptor

A loop node: repeats its steps until `until` returns true (bounded by `maxIterations`).

## Properties

### id

> **id**: `string`

***

### maxIterations

> **maxIterations**: `number`

***

### steps

> **steps**: [`LoopStep`](../type-aliases/LoopStep.md)[]

***

### type

> **type**: `"loop"`

***

### until

> **until**: (`ctx`) => `boolean`

#### Parameters

##### ctx

[`WorkflowContext`](WorkflowContext.md)

#### Returns

`boolean`
