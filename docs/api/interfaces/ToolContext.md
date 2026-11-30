[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / ToolContext

# Interface: ToolContext

Defined in: [src/descriptors/tool.ts:12](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/descriptors/tool.ts#L12)

Execution context passed to a tool: cancellation and progress reporting.

## Properties

### signal

> **signal**: `AbortSignal`

Defined in: [src/descriptors/tool.ts:13](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/descriptors/tool.ts#L13)

## Methods

### progress()

> **progress**(`status`): `Promise`\<`void`\>

Defined in: [src/descriptors/tool.ts:14](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/descriptors/tool.ts#L14)

#### Parameters

##### status

`string`

#### Returns

`Promise`\<`void`\>
