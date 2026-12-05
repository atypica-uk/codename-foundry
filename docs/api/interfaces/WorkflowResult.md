[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / WorkflowResult

# Interface: WorkflowResult

The result of a workflow run.

## Properties

### artifacts

> **artifacts**: `Record`\<`string`, `unknown`\>

***

### loops?

> `optional` **loops?**: `Record`\<`string`, \{ `converged`: `boolean`; `iterations`: `number`; \}\>

***

### output

> **output**: `unknown`

***

### status

> **status**: `"completed"` \| `"aborted"`

***

### usage?

> `optional` **usage?**: [`RunUsage`](RunUsage.md)

Aggregate usage for the workflow; always populated, optional so existing literals keep compiling.

***

### workflowID

> **workflowID**: `string`
