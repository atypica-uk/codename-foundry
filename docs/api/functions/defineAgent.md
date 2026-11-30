[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / defineAgent

# Function: defineAgent()

> **defineAgent**(`input`): `object`

Defined in: [src/descriptors/agent.ts:24](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/descriptors/agent.ts#L24)

Validates and returns an `AgentDescriptor`; throws `FoundryError("INVALID_DESCRIPTOR")` on invalid input.

## Parameters

### input

`unknown`

## Returns

`object`

### description

> **description**: `string`

### id

> **id**: `string`

### maxTokens?

> `optional` **maxTokens**: `number`

### metadata?

> `optional` **metadata**: `Record`\<`string`, `unknown`\>

### mode?

> `optional` **mode**: `"primary"` \| `"subagent"`

### model?

> `optional` **model**: \{ `tier`: `"fast"` \| `"balanced"` \| `"powerful"`; \} \| \{ `modelID`: `string`; `providerID`: `string`; \}

### name?

> `optional` **name**: `string`

### permissions?

> `optional` **permissions**: `object`[]

### system

> **system**: `string`

### temperature?

> `optional` **temperature**: `number`

### tools?

> `optional` **tools**: `string`[]
