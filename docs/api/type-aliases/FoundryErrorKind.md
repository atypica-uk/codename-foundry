[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / FoundryErrorKind

# Type Alias: FoundryErrorKind

> **FoundryErrorKind** = `"environment"` \| `"retryable"` \| `"model_unavailable"`

The failure disposition used to decide whether a run may be retried or
failed over.

This is also a stable, bounded label set for metrics and logs. Adding a kind
is a minor change; renaming or removing one is breaking.
