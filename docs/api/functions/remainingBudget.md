[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / remainingBudget

# Function: remainingBudget()

> **remainingBudget**(`budget`, `used`): [`Budget`](../interfaces/Budget.md) \| `undefined`

Subtracts used amounts from a budget, clamping every dimension at zero.

Returns `undefined` when the budget or every dimension is undefined.

## Parameters

### budget

[`Budget`](../interfaces/Budget.md) \| `undefined`

### used

[`RunUsage`](../interfaces/RunUsage.md)

## Returns

[`Budget`](../interfaces/Budget.md) \| `undefined`
