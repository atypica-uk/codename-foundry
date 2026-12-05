[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / validateCapabilities

# Function: validateCapabilities()

> **validateCapabilities**(`input`): [`CapabilitySet`](../interfaces/CapabilitySet.md)

Validates a capability set and returns the validated set.

Throws `FoundryError("INVALID_DESCRIPTOR")` for unknown keys, unknown tool
names, non-string or empty entries, relative or traversal paths, null bytes,
and a non-boolean `allowShell`.

## Parameters

### input

`unknown`

## Returns

[`CapabilitySet`](../interfaces/CapabilitySet.md)
