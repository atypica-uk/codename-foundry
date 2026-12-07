[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / definePlugin

# Function: definePlugin()

> **definePlugin**(`plugin`): [`FoundryPlugin`](../interfaces/FoundryPlugin.md)

Validates and returns a plugin unchanged.

Throws `FoundryError("INVALID_DESCRIPTOR")` for an unknown API version, a
malformed id, unknown keys, a plugin with no section, an empty section, a
duplicate sink id or a malformed sink. Provider-route and brokered-tool
entries are validated by the plugin section work that implements them.

## Parameters

### plugin

[`FoundryPlugin`](../interfaces/FoundryPlugin.md)

## Returns

[`FoundryPlugin`](../interfaces/FoundryPlugin.md)
