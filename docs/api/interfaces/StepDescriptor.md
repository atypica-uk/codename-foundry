[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / StepDescriptor

# Interface: StepDescriptor

A single agent step: consumes/produces artifacts, builds a prompt, optionally skipped by `when`.

## Properties

### agent

> **agent**: `string`

***

### consumes?

> `optional` **consumes**: `string`[]

***

### id

> **id**: `string`

***

### produces

> **produces**: [`ArtifactSpec`](ArtifactSpec.md)

***

### prompt()

> **prompt**: (`ctx`) => `string`

#### Parameters

##### ctx

[`WorkflowContext`](WorkflowContext.md)

#### Returns

`string`

***

### when()?

> `optional` **when**: (`ctx`) => `boolean`

#### Parameters

##### ctx

[`WorkflowContext`](WorkflowContext.md)

#### Returns

`boolean`
