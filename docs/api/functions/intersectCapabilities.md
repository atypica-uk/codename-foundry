[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / intersectCapabilities

# Function: intersectCapabilities()

> **intersectCapabilities**(`a?`, `b?`): [`CapabilitySet`](../interfaces/CapabilitySet.md) \| `undefined`

Intersects two capability sets into the narrowest set both permit.

Tools intersect by membership (an empty set stays empty), path roots use
containment (the nested root wins, disjoint sets become `[]`, and `undefined`
means unconstrained), and `allowShell: false` wins over `true` or an omitted
value. Returns `undefined` only when both sets are omitted.

## Parameters

### a?

[`CapabilitySet`](../interfaces/CapabilitySet.md)

### b?

[`CapabilitySet`](../interfaces/CapabilitySet.md)

## Returns

[`CapabilitySet`](../interfaces/CapabilitySet.md) \| `undefined`
