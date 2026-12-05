[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / validateBudget

# Function: validateBudget()

> **validateBudget**(`value`): [`Budget`](../interfaces/Budget.md)

Validates a budget and returns the validated value.

Throws `FoundryError("INVALID_DESCRIPTOR")` for a non-object input, an empty
budget, unknown keys, non-finite or negative cost, and token, turn or
duration limits that are not positive integers.

## Parameters

### value

`unknown`

## Returns

[`Budget`](../interfaces/Budget.md)
