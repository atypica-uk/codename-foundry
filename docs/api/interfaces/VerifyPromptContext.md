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

***

### input

> **input**: [`WorkflowInput`](WorkflowInput.md)

#### Inherited from

[`WorkflowContext`](WorkflowContext.md).[`input`](WorkflowContext.md#input)

***

### mode

> **mode**: `"verify"` \| `"refute"`
