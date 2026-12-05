[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / resolveModel

# Function: resolveModel()

> **resolveModel**(`ref`, `policy`): `object`

Resolves a `ModelRef` (or the policy default) to its first concrete `{ providerID, modelID }`.

## Parameters

### ref

\{ `tier`: `"fast"` \| `"balanced"` \| `"powerful"`; \} \| \{ `modelID`: `string`; `providerID`: `string`; \} \| `undefined`

### policy

#### defaultTier

`"fast"` \| `"balanced"` \| `"powerful"` = `modelTierSchema`

#### tiers

\{ `balanced`: \{ `modelID`: `string`; `providerID`: `string`; \} \| `object`[]; `fast`: \{ `modelID`: `string`; `providerID`: `string`; \} \| `object`[]; `powerful`: \{ `modelID`: `string`; `providerID`: `string`; \} \| `object`[]; \} = `...`

#### tiers.balanced

\{ `modelID`: `string`; `providerID`: `string`; \} \| `object`[] = `tierModelsSchema`

#### tiers.fast

\{ `modelID`: `string`; `providerID`: `string`; \} \| `object`[] = `tierModelsSchema`

#### tiers.powerful

\{ `modelID`: `string`; `providerID`: `string`; \} \| `object`[] = `tierModelsSchema`

## Returns

`object`

### modelID

> **modelID**: `string`

### providerID

> **providerID**: `string`
