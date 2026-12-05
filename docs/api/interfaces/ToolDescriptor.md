[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / ToolDescriptor

# Interface: ToolDescriptor

A foundation-authored tool: name, description, JSON-Schema input, and executor.

## Properties

### description

> **description**: `string`

***

### input

> **input**: [`JSONSchema`](../type-aliases/JSONSchema.md)

***

### name

> **name**: `string`

***

### namespace?

> `optional` **namespace?**: `string`

## Methods

### execute()

> **execute**(`input`, `ctx`): `Promise`\<[`ToolResult`](ToolResult.md)\>

#### Parameters

##### input

`unknown`

##### ctx

[`ToolContext`](ToolContext.md)

#### Returns

`Promise`\<[`ToolResult`](ToolResult.md)\>
