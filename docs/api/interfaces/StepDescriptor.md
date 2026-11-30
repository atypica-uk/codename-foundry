[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / StepDescriptor

# Interface: StepDescriptor

Defined in: [src/orchestration/workflow.ts:23](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/workflow.ts#L23)

A single agent step: consumes/produces artifacts, builds a prompt, optionally skipped by `when`.

## Properties

### agent

> **agent**: `string`

Defined in: [src/orchestration/workflow.ts:25](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/workflow.ts#L25)

***

### consumes?

> `optional` **consumes**: `string`[]

Defined in: [src/orchestration/workflow.ts:26](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/workflow.ts#L26)

***

### id

> **id**: `string`

Defined in: [src/orchestration/workflow.ts:24](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/workflow.ts#L24)

***

### produces

> **produces**: [`ArtifactSpec`](ArtifactSpec.md)

Defined in: [src/orchestration/workflow.ts:27](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/workflow.ts#L27)

***

### prompt()

> **prompt**: (`ctx`) => `string`

Defined in: [src/orchestration/workflow.ts:28](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/workflow.ts#L28)

#### Parameters

##### ctx

[`WorkflowContext`](WorkflowContext.md)

#### Returns

`string`

***

### when()?

> `optional` **when**: (`ctx`) => `boolean`

Defined in: [src/orchestration/workflow.ts:29](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/workflow.ts#L29)

#### Parameters

##### ctx

[`WorkflowContext`](WorkflowContext.md)

#### Returns

`boolean`
