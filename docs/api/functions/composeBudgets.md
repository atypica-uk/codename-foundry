[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / composeBudgets

# Function: composeBudgets()

> **composeBudgets**(...`budgets`): [`Budget`](../interfaces/Budget.md) \| `undefined`

Composes budgets into the narrowest budget each dimension permits.

Every defined dimension takes the minimum across the inputs. Returns
`undefined` when no dimension is defined.

## Parameters

### budgets

...([`Budget`](../interfaces/Budget.md) \| `undefined`)[]

## Returns

[`Budget`](../interfaces/Budget.md) \| `undefined`
