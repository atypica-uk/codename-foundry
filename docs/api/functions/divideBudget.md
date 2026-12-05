[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / divideBudget

# Function: divideBudget()

> **divideBudget**(`budget`, `parts`): [`Budget`](../interfaces/Budget.md) \| `undefined`

Divides additive budget dimensions across concurrent consumers.

Cost, token and turn limits are split; duration is wall-clock and stays
shared. Token and turn shares are at least one so a run can still start.

## Parameters

### budget

[`Budget`](../interfaces/Budget.md) \| `undefined`

### parts

`number`

## Returns

[`Budget`](../interfaces/Budget.md) \| `undefined`
