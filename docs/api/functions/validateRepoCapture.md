[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / validateRepoCapture

# Function: validateRepoCapture()

> **validateRepoCapture**(`value`): [`RepoCapture`](../type-aliases/RepoCapture.md)[] \| `"all"`

Validates a capture selection and returns the normalized selection.

Accepts `"all"` or a non-empty array of known capture names without
duplicates. Throws `FoundryError("INVALID_DESCRIPTOR")` for anything else.

## Parameters

### value

`unknown`

## Returns

[`RepoCapture`](../type-aliases/RepoCapture.md)[] \| `"all"`
