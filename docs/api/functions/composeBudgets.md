[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / composeBudgets

# Function: composeBudgets()

> **composeBudgets**(...`budgets`): `undefined` \| [`Budget`](../interfaces/Budget.md)

Composes budgets into the narrowest budget each dimension permits.

Every defined dimension takes the minimum across the inputs. Returns
`undefined` when no dimension is defined.

## Parameters

### budgets

...(`undefined` \| [`Budget`](../interfaces/Budget.md))[]

## Returns

`undefined` \| [`Budget`](../interfaces/Budget.md)
