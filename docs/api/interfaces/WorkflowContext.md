[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / WorkflowContext

# Interface: WorkflowContext

Context passed to step prompts and predicates: the workflow input and latest artifacts.

## Extended by

- [`VerifyPromptContext`](VerifyPromptContext.md)

## Properties

### artifacts

> **artifacts**: `Readonly`\<`Record`\<`string`, `unknown`\>\>

***

### index?

> `optional` **index?**: `number`

The zero-based `forEach` item index; undefined outside a `forEach` body.

***

### input

> **input**: [`WorkflowInput`](WorkflowInput.md)

***

### item?

> `optional` **item?**: `unknown`

The current `forEach` item; undefined outside a `forEach` body.

***

### total?

> `optional` **total?**: `number`

The total `forEach` item count; undefined outside a `forEach` body.
