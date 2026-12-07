[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / validateRunSystem

# Function: validateRunSystem()

> **validateRunSystem**(`value`): [`RunSystemInstruction`](../interfaces/RunSystemInstruction.md)

Validates a per-run system instruction.

Only `append` is supported in v1. The object is strict: unknown keys, a
non-object value, or an empty append string is `INVALID_DESCRIPTOR`.

## Parameters

### value

`unknown`

## Returns

[`RunSystemInstruction`](../interfaces/RunSystemInstruction.md)
