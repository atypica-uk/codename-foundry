[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / RawEvent

# Interface: RawEvent

A raw event from the OpenCode session stream, before translation to `FoundryEvent`.

## Properties

### data?

> `optional` **data?**: `Record`\<`string`, `unknown`\>

The raw event payload.

***

### type

> **type**: `string`

The raw event type, such as `session.usage.updated` or `session.tool.success`.
