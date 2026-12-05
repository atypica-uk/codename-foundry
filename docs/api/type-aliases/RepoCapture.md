[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / RepoCapture

# Type Alias: RepoCapture

> **RepoCapture** = `"head"` \| `"tree"` \| `"status"` \| `"diff"`

A repository state field a step may capture.

`"status"` is a readability alias: status is always captured, so including it
changes nothing. `"head"` and `"tree"` are omitted in an unborn repository,
and `"diff"` is computed against the empty tree there.
