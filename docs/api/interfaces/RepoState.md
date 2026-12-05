[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / RepoState

# Interface: RepoState

The repository state captured for one step.

`dirty`, `status` and `changedFiles` are always present and reflect the
working tree versus HEAD (including non-ignored untracked files). `head`,
`tree` and `diff` are present only when requested; `diff` is `""` when there
are no changes and `truncated` is set only when the diff exceeded its cap.

Status and diff text can contain secrets from the repository; treat a
captured state as sensitive.

## Properties

### changedFiles

> **changedFiles**: `string`[]

Status paths plus non-ignored untracked files, relative to the run directory.

***

### diff?

> `optional` **diff?**: `string`

Changes versus HEAD (or the empty tree when unborn), possibly truncated.

***

### dirty

> **dirty**: `boolean`

Whether status entries or non-ignored untracked files exist.

***

### head?

> `optional` **head?**: `string`

The commit ID of HEAD; omitted in an unborn repository.

***

### status

> **status**: `string`

Rendered porcelain v1 status lines, empty when clean.

***

### tree?

> `optional` **tree?**: `string`

The tree ID of HEAD; omitted in an unborn repository.

***

### truncated?

> `optional` **truncated?**: `boolean`

Whether the diff exceeded the capture cap.
