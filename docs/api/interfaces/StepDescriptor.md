[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / StepDescriptor

# Interface: StepDescriptor

A single agent step: consumes/produces artifacts, builds a prompt, optionally skipped by `when`.

## Properties

### agent

> **agent**: `string`

***

### capabilities?

> `optional` **capabilities**: [`CapabilitySet`](CapabilitySet.md) \| (`ctx`) => [`CapabilitySet`](CapabilitySet.md)

Narrow this step's capabilities; resolved after `when` and intersected with the workflow baseline.

***

### capture?

> `optional` **capture**: [`RepoCapture`](../type-aliases/RepoCapture.md)[] \| `"all"`

Capture the repository state after this step and store it as the
`<step.id>.repo` artifact. Requires isolated mode and is rejected inside a
`parallel` node. `"all"` selects every field.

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
