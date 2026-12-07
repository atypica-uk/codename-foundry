[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / approachingDimension

# Function: approachingDimension()

> **approachingDimension**(`budget`, `used`, `at`): [`BudgetDimension`](../type-aliases/BudgetDimension.md) \| `undefined`

Returns the first dimension at or above `at` of its limit but not yet at the
hard limit, in cost, token, turn then duration order.

Zero-valued limits are ignored because their hard threshold is immediate.

## Parameters

### budget

[`Budget`](../interfaces/Budget.md)

### used

[`RunUsage`](../interfaces/RunUsage.md)

### at

`number`

## Returns

[`BudgetDimension`](../type-aliases/BudgetDimension.md) \| `undefined`
