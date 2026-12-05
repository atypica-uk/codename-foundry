[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / WorkflowInput

# Interface: WorkflowInput

Input to a workflow run.

## Properties

### budget?

> `optional` **budget?**: [`Budget`](Budget.md)

Limits for the whole workflow; step budgets compose narrow-only with the remaining workflow budget.

***

### capabilities?

> `optional` **capabilities?**: [`CapabilitySet`](CapabilitySet.md)

Narrow every step's capabilities; step capabilities are intersected with this baseline.

***

### directory?

> `optional` **directory?**: `string`

***

### files?

> `optional` **files?**: [`Attachment`](Attachment.md)[]

***

### prompt

> **prompt**: `string`

***

### signal?

> `optional` **signal?**: `AbortSignal`
