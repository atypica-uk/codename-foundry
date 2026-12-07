[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / EventSink

# Interface: EventSink

A synchronous, observer-only subscriber to runtime lifecycle events.

## Properties

### id

> **id**: `string`

Stable within the plugin; unique across plugins.

***

### scopes?

> `optional` **scopes?**: readonly [`SinkScope`](../type-aliases/SinkScope.md)[]

Omitted means every scope.

***

### types?

> `optional` **types?**: readonly `string`[]

Exact `event.type` filter; omitted means every type in scope.

## Methods

### close()?

> `optional` **close**(): `void` \| `Promise`\<`void`\>

Flush or close at `Foundry.close()`; bounded and error-isolated.

#### Returns

`void` \| `Promise`\<`void`\>

***

### onError()?

> `optional` **onError**(`error`, `event`): `void`

Isolated diagnostics; a throw here is swallowed.

#### Parameters

##### error

`unknown`

##### event

[`SinkEvent`](../type-aliases/SinkEvent.md)

#### Returns

`void`

***

### onEvent()

> **onEvent**(`event`): `void`

Must not block; async work is the sink's responsibility.

#### Parameters

##### event

[`SinkEvent`](../type-aliases/SinkEvent.md)

#### Returns

`void`
