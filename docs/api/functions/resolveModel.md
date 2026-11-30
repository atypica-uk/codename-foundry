[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / resolveModel

# Function: resolveModel()

> **resolveModel**(`ref`, `policy`): `object`

Resolves a `ModelRef` (or the policy default) to a concrete `{ providerID, modelID }`.

## Parameters

### ref

`undefined` | \{ `tier`: `"fast"` \| `"balanced"` \| `"powerful"`; \} | \{ `modelID`: `string`; `providerID`: `string`; \}

### policy

#### defaultTier

`"fast"` \| `"balanced"` \| `"powerful"` = `modelTierSchema`

#### tiers

\{ `balanced`: \{ `modelID`: `string`; `providerID`: `string`; \}; `fast`: \{ `modelID`: `string`; `providerID`: `string`; \}; `powerful`: \{ `modelID`: `string`; `providerID`: `string`; \}; \} = `...`

#### tiers.balanced

\{ `modelID`: `string`; `providerID`: `string`; \} = `concreteModelSchema`

#### tiers.balanced.modelID

`string` = `...`

#### tiers.balanced.providerID

`string` = `...`

#### tiers.fast

\{ `modelID`: `string`; `providerID`: `string`; \} = `concreteModelSchema`

#### tiers.fast.modelID

`string` = `...`

#### tiers.fast.providerID

`string` = `...`

#### tiers.powerful

\{ `modelID`: `string`; `providerID`: `string`; \} = `concreteModelSchema`

#### tiers.powerful.modelID

`string` = `...`

#### tiers.powerful.providerID

`string` = `...`

## Returns

`object`

### modelID

> **modelID**: `string`

### providerID

> **providerID**: `string`
