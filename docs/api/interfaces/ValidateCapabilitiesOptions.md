[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / ValidateCapabilitiesOptions

# Interface: ValidateCapabilitiesOptions

Options for [validateCapabilities](../functions/validateCapabilities.md).

## Properties

### knownTools?

> `optional` **knownTools?**: readonly `string`[]

Additional tool names a capability set may reference, such as configured
brokered tools. The built-in `KNOWN_TOOLS` remain the default; this only
adds names, it never widens a manifest.
