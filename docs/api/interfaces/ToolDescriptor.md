[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / ToolDescriptor

# Interface: ToolDescriptor

Defined in: [src/descriptors/tool.ts:18](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/descriptors/tool.ts#L18)

A foundation-authored tool: name, description, JSON-Schema input, and executor.

## Properties

### description

> **description**: `string`

Defined in: [src/descriptors/tool.ts:20](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/descriptors/tool.ts#L20)

***

### input

> **input**: [`JSONSchema`](../type-aliases/JSONSchema.md)

Defined in: [src/descriptors/tool.ts:21](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/descriptors/tool.ts#L21)

***

### name

> **name**: `string`

Defined in: [src/descriptors/tool.ts:19](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/descriptors/tool.ts#L19)

***

### namespace?

> `optional` **namespace**: `string`

Defined in: [src/descriptors/tool.ts:23](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/descriptors/tool.ts#L23)

## Methods

### execute()

> **execute**(`input`, `ctx`): `Promise`\<[`ToolResult`](ToolResult.md)\>

Defined in: [src/descriptors/tool.ts:22](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/descriptors/tool.ts#L22)

#### Parameters

##### input

`unknown`

##### ctx

[`ToolContext`](ToolContext.md)

#### Returns

`Promise`\<[`ToolResult`](ToolResult.md)\>
