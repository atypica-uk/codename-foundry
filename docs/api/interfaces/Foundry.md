[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / Foundry

# Interface: Foundry

The runtime handle: run/stream agents over the configured catalog and model policy.

## Properties

### agents

> `readonly` **agents**: `ReadonlyMap`\<`string`, \{ `description`: `string`; `id`: `string`; `maxTokens?`: `number`; `metadata?`: `Record`\<`string`, `unknown`\>; `mode?`: `"primary"` \| `"subagent"`; `model?`: \{ `tier`: `"fast"` \| `"balanced"` \| `"powerful"`; \} \| \{ `modelID`: `string`; `providerID`: `string`; \}; `name?`: `string`; `permissions?`: `object`[]; `system`: `string`; `temperature?`: `number`; `tools?`: `string`[]; \}\>

***

### mode

> `readonly` **mode**: `"isolated"` \| `"embedded"` \| `"client"`

The configured runtime mode; repository capture requires `"isolated"`.

## Methods

### close()

> **close**(): `Promise`\<`void`\>

#### Returns

`Promise`\<`void`\>

***

### run()

> **run**(`agent`, `input`): `Promise`\<[`RunResult`](RunResult.md)\>

#### Parameters

##### agent

`string` \| \{ `description`: `string`; `id`: `string`; `maxTokens?`: `number`; `metadata?`: `Record`\<`string`, `unknown`\>; `mode?`: `"primary"` \| `"subagent"`; `model?`: \{ `tier`: `"fast"` \| `"balanced"` \| `"powerful"`; \} \| \{ `modelID`: `string`; `providerID`: `string`; \}; `name?`: `string`; `permissions?`: `object`[]; `system`: `string`; `temperature?`: `number`; `tools?`: `string`[]; \}

##### input

[`RunInput`](RunInput.md)

#### Returns

`Promise`\<[`RunResult`](RunResult.md)\>

***

### runCommand()

> **runCommand**(`input`): `Promise`\<[`CommandResult`](CommandResult.md)\>

Runs a command in the runtime's trust domain.

#### Parameters

##### input

[`CommandInput`](CommandInput.md)

#### Returns

`Promise`\<[`CommandResult`](CommandResult.md)\>

***

### stream()

> **stream**(`agent`, `input`): `AsyncIterable`\<[`FoundryEvent`](../type-aliases/FoundryEvent.md)\>

#### Parameters

##### agent

`string` \| \{ `description`: `string`; `id`: `string`; `maxTokens?`: `number`; `metadata?`: `Record`\<`string`, `unknown`\>; `mode?`: `"primary"` \| `"subagent"`; `model?`: \{ `tier`: `"fast"` \| `"balanced"` \| `"powerful"`; \} \| \{ `modelID`: `string`; `providerID`: `string`; \}; `name?`: `string`; `permissions?`: `object`[]; `system`: `string`; `temperature?`: `number`; `tools?`: `string`[]; \}

##### input

[`RunInput`](RunInput.md)

#### Returns

`AsyncIterable`\<[`FoundryEvent`](../type-aliases/FoundryEvent.md)\>
