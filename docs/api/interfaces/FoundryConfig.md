[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / FoundryConfig

# Interface: FoundryConfig

The top-level configuration for `createFoundry`.

## Properties

### agents?

> `optional` **agents**: [`AgentsConfig`](../type-aliases/AgentsConfig.md)

***

### modelPolicy

> **modelPolicy**: `object`

#### defaultTier

> **defaultTier**: `"fast"` \| `"balanced"` \| `"powerful"` = `modelTierSchema`

#### tiers

> **tiers**: `object`

##### tiers.balanced

> **balanced**: `object` = `concreteModelSchema`

##### tiers.balanced.modelID

> **modelID**: `string`

##### tiers.balanced.providerID

> **providerID**: `string`

##### tiers.fast

> **fast**: `object` = `concreteModelSchema`

##### tiers.fast.modelID

> **modelID**: `string`

##### tiers.fast.providerID

> **providerID**: `string`

##### tiers.powerful

> **powerful**: `object` = `concreteModelSchema`

##### tiers.powerful.modelID

> **modelID**: `string`

##### tiers.powerful.providerID

> **providerID**: `string`

***

### runtime?

> `optional` **runtime**: [`RuntimeOptions`](../type-aliases/RuntimeOptions.md)

***

### tools?

> `optional` **tools**: [`ToolDescriptor`](ToolDescriptor.md)[]
