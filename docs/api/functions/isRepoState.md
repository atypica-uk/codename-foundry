[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / isRepoState

# Function: isRepoState()

> **isRepoState**(`value`): `value is RepoState`

Narrows an untrusted value to a well-formed [RepoState](../interfaces/RepoState.md).

Used by the host client to validate the container's control response. The
value must be a plain object with known keys, a boolean `dirty`, a string
`status`, an array of string `changedFiles`, and string
`head`/`tree`/`diff` and boolean `truncated` when present.

## Parameters

### value

`unknown`

## Returns

`value is RepoState`
