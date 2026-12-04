[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / VerifyDescriptor

# Interface: VerifyDescriptor

A verify node: runs one read-only verifier per finding and stores the aggregate.

## Properties

### agent

> **agent**: `string`

***

### budget?

> `optional` **budget**: [`Budget`](Budget.md)

Limits for each verifier run, composed narrow-only with the workflow budget.

***

### capabilities?

> `optional` **capabilities**: [`CapabilitySet`](CapabilitySet.md)

Narrows the verifier capability set, intersected with the workflow baseline.

***

### concurrency?

> `optional` **concurrency**: `number`

The verifier pool bound; an integer from 1 to 16, default 4.

***

### findings

> **findings**: `string`

The findings artifact name: a `string[]` or `{ findings: string[] }`.

***

### id

> **id**: `string`

***

### mode?

> `optional` **mode**: `"verify"` \| `"refute"`

Confirm findings (default) or actively try to refute them.

***

### produces

> **produces**: [`ArtifactSpec`](ArtifactSpec.md)

The aggregate artifact; `schema` is validation-only.

***

### prompt()?

> `optional` **prompt**: (`ctx`) => `string`

Builds the scenario for one finding; the framework appends the reply suffix.

#### Parameters

##### ctx

[`VerifyPromptContext`](VerifyPromptContext.md)

#### Returns

`string`

***

### type

> **type**: `"verify"`

***

### when()?

> `optional` **when**: (`ctx`) => `boolean`

#### Parameters

##### ctx

[`WorkflowContext`](WorkflowContext.md)

#### Returns

`boolean`
