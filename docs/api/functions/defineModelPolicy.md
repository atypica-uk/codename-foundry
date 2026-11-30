[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / defineModelPolicy

# Function: defineModelPolicy()

> **defineModelPolicy**(`input`): `object`

Defined in: [src/descriptors/model.ts:34](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/descriptors/model.ts#L34)

Validates and returns a `ModelPolicy`; throws `FoundryError("INVALID_DESCRIPTOR")` on invalid input.

## Parameters

### input

`unknown`

## Returns

`object`

### defaultTier

> **defaultTier**: `"fast"` \| `"balanced"` \| `"powerful"` = `modelTierSchema`

### tiers

> **tiers**: `object`

#### tiers.balanced

> **balanced**: `object` = `concreteModelSchema`

#### tiers.balanced.modelID

> **modelID**: `string`

#### tiers.balanced.providerID

> **providerID**: `string`

#### tiers.fast

> **fast**: `object` = `concreteModelSchema`

#### tiers.fast.modelID

> **modelID**: `string`

#### tiers.fast.providerID

> **providerID**: `string`

#### tiers.powerful

> **powerful**: `object` = `concreteModelSchema`

#### tiers.powerful.modelID

> **modelID**: `string`

#### tiers.powerful.providerID

> **providerID**: `string`
