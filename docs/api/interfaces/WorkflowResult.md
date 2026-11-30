[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / WorkflowResult

# Interface: WorkflowResult

The result of a workflow run.

## Properties

### artifacts

> **artifacts**: `Record`\<`string`, `unknown`\>

***

### loops?

> `optional` **loops**: `Record`\<`string`, \{ `converged`: `boolean`; `iterations`: `number`; \}\>

***

### output

> **output**: `unknown`

***

### status

> **status**: `"completed"` \| `"aborted"`

***

### workflowID

> **workflowID**: `string`
