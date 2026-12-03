[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / remainingBudget

# Function: remainingBudget()

> **remainingBudget**(`budget`, `used`): `undefined` \| [`Budget`](../interfaces/Budget.md)

Subtracts used amounts from a budget, clamping every dimension at zero.

Returns `undefined` when the budget or every dimension is undefined.

## Parameters

### budget

`undefined` | [`Budget`](../interfaces/Budget.md)

### used

[`RunUsage`](../interfaces/RunUsage.md)

## Returns

`undefined` \| [`Budget`](../interfaces/Budget.md)
