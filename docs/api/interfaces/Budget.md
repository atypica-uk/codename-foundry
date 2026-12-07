[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / Budget

# Interface: Budget

Limits for a run, step or workflow.

At least one dimension must be defined. `maxCost` is USD and may be zero to
forbid spending; the other dimensions must be positive integers.

## Properties

### maxCost?

> `optional` **maxCost?**: `number`

Maximum cost in USD; finite and greater than or equal to zero.

***

### maxDurationMs?

> `optional` **maxDurationMs?**: `number`

Maximum wall-clock duration in milliseconds; a positive integer.

***

### maxTokens?

> `optional` **maxTokens?**: `number`

Maximum total tokens; a positive integer.

***

### maxTurns?

> `optional` **maxTurns?**: `number`

Maximum model steps; a positive integer.

***

### wrapUp?

> `optional` **wrapUp?**: [`BudgetWrapUp`](BudgetWrapUp.md)

Ask the agent to finish before a hard limit; applies to every defined dimension.
