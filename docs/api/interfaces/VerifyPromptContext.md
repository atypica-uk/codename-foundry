[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / VerifyPromptContext

# Interface: VerifyPromptContext

The context a verify prompt receives for one finding.

## Extends

- [`WorkflowContext`](WorkflowContext.md)

## Properties

### artifacts

> **artifacts**: `Readonly`\<`Record`\<`string`, `unknown`\>\>

#### Inherited from

[`WorkflowContext`](WorkflowContext.md).[`artifacts`](WorkflowContext.md#artifacts)

***

### finding

> **finding**: `string`

***

### index

> **index**: `number`

The finding index within the findings artifact, not the `forEach` item index.

#### Overrides

[`WorkflowContext`](WorkflowContext.md).[`index`](WorkflowContext.md#index)

***

### input

> **input**: [`WorkflowInput`](WorkflowInput.md)

#### Inherited from

[`WorkflowContext`](WorkflowContext.md).[`input`](WorkflowContext.md#input)

***

### item?

> `optional` **item?**: `unknown`

The current `forEach` item; undefined outside a `forEach` body.

#### Inherited from

[`WorkflowContext`](WorkflowContext.md).[`item`](WorkflowContext.md#item)

***

### itemIndex?

> `optional` **itemIndex?**: `number`

The `forEach` item index when this verify node runs inside a `forEach` body.

***

### mode

> **mode**: `"verify"` \| `"refute"`

***

### total?

> `optional` **total?**: `number`

The total `forEach` item count; undefined outside a `forEach` body.

#### Inherited from

[`WorkflowContext`](WorkflowContext.md).[`total`](WorkflowContext.md#total)
