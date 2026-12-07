[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / BudgetWrapUp

# Interface: BudgetWrapUp

A soft threshold that asks the agent to finish before the hard budget.

## Properties

### at

> **at**: `number`

The fraction of a hard limit at which to interrupt and ask for a final answer; between 0 and 1.

***

### prompt?

> `optional` **prompt?**: `string`

The wrap-up prompt; defaults to a built-in finish-now instruction.
