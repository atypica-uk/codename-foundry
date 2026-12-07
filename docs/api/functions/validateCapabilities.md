[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / validateCapabilities

# Function: validateCapabilities()

> **validateCapabilities**(`input`, `options?`): [`CapabilitySet`](../interfaces/CapabilitySet.md)

Validates a capability set and returns the validated set.

Throws `FoundryError("INVALID_DESCRIPTOR")` for unknown keys, unknown tool
names, non-string or empty entries, relative or traversal paths, null bytes,
and a non-boolean `allowShell`. `options.knownTools` adds configured tool
names (for example brokered tools) to the built-in allowlist.

## Parameters

### input

`unknown`

### options?

[`ValidateCapabilitiesOptions`](../interfaces/ValidateCapabilitiesOptions.md) = `{}`

## Returns

[`CapabilitySet`](../interfaces/CapabilitySet.md)
