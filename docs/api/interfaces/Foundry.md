[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / Foundry

# Interface: Foundry

Defined in: [src/runtime/foundry.ts:13](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/runtime/foundry.ts#L13)

The runtime handle: run/stream agents over the configured catalog and model policy.

## Properties

### agents

> `readonly` **agents**: `ReadonlyMap`\<`string`, \{ `description`: `string`; `id`: `string`; `maxTokens`: `number`; `metadata`: `Record`\<`string`, `unknown`\>; `mode`: `"primary"` \| `"subagent"`; `model`: \{ `tier`: `"fast"` \| `"balanced"` \| `"powerful"`; \} \| \{ `modelID`: `string`; `providerID`: `string`; \}; `name`: `string`; `permissions`: `object`[]; `system`: `string`; `temperature`: `number`; `tools`: `string`[]; \}\>

Defined in: [src/runtime/foundry.ts:14](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/runtime/foundry.ts#L14)

## Methods

### close()

> **close**(): `Promise`\<`void`\>

Defined in: [src/runtime/foundry.ts:17](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/runtime/foundry.ts#L17)

#### Returns

`Promise`\<`void`\>

***

### run()

> **run**(`agent`, `input`): `Promise`\<[`RunResult`](RunResult.md)\>

Defined in: [src/runtime/foundry.ts:15](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/runtime/foundry.ts#L15)

#### Parameters

##### agent

`string` | \{ `description`: `string`; `id`: `string`; `maxTokens`: `number`; `metadata`: `Record`\<`string`, `unknown`\>; `mode`: `"primary"` \| `"subagent"`; `model`: \{ `tier`: `"fast"` \| `"balanced"` \| `"powerful"`; \} \| \{ `modelID`: `string`; `providerID`: `string`; \}; `name`: `string`; `permissions`: `object`[]; `system`: `string`; `temperature`: `number`; `tools`: `string`[]; \}

##### input

[`RunInput`](RunInput.md)

#### Returns

`Promise`\<[`RunResult`](RunResult.md)\>

***

### stream()

> **stream**(`agent`, `input`): `AsyncIterable`\<[`FoundryEvent`](../type-aliases/FoundryEvent.md)\>

Defined in: [src/runtime/foundry.ts:16](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/runtime/foundry.ts#L16)

#### Parameters

##### agent

`string` | \{ `description`: `string`; `id`: `string`; `maxTokens`: `number`; `metadata`: `Record`\<`string`, `unknown`\>; `mode`: `"primary"` \| `"subagent"`; `model`: \{ `tier`: `"fast"` \| `"balanced"` \| `"powerful"`; \} \| \{ `modelID`: `string`; `providerID`: `string`; \}; `name`: `string`; `permissions`: `object`[]; `system`: `string`; `temperature`: `number`; `tools`: `string`[]; \}

##### input

[`RunInput`](RunInput.md)

#### Returns

`AsyncIterable`\<[`FoundryEvent`](../type-aliases/FoundryEvent.md)\>
