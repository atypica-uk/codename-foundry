[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / FoundryConfig

# Interface: FoundryConfig

Defined in: [src/config/config.ts:14](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/config/config.ts#L14)

The top-level configuration for `createFoundry`.

## Properties

### agents?

> `optional` **agents**: [`AgentsConfig`](../type-aliases/AgentsConfig.md)

Defined in: [src/config/config.ts:16](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/config/config.ts#L16)

***

### modelPolicy

> **modelPolicy**: `object`

Defined in: [src/config/config.ts:15](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/config/config.ts#L15)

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

Defined in: [src/config/config.ts:18](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/config/config.ts#L18)

***

### tools?

> `optional` **tools**: [`ToolDescriptor`](ToolDescriptor.md)[]

Defined in: [src/config/config.ts:17](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/config/config.ts#L17)
