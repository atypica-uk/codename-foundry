[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / RunResult

# Interface: RunResult

The result of a single agent run.

## Properties

### error?

> `optional` **error?**: [`FoundryError`](../classes/FoundryError.md)

***

### output

> **output**: `string`

***

### repo?

> `optional` **repo?**: [`RepoState`](RepoState.md)

The repository state captured for the successful run, when requested.

***

### runID

> **runID**: `string`

***

### sessionID

> **sessionID**: `string`

***

### status

> **status**: [`RunStatus`](../type-aliases/RunStatus.md)

***

### usage?

> `optional` **usage?**: [`RunUsage`](RunUsage.md)

***

### value?

> `optional` **value?**: `unknown`

The validated structured value when `RunInput.output` was provided.
