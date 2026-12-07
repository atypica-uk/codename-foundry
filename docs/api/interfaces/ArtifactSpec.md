[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / ArtifactSpec

# Interface: ArtifactSpec

An artifact a step produces: a name and an optional Zod schema for structured output.

## Properties

### name

> **name**: `string`

***

### repair?

> `optional` **repair?**: `number`

Repair turns for invalid structured output; an integer from 0 to 5, default 1.

***

### schema?

> `optional` **schema?**: `ZodType`\<`unknown`, `unknown`, `$ZodTypeInternals`\<`unknown`, `unknown`\>\>
