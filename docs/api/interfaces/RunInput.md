[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / RunInput

# Interface: RunInput

Input to a single agent run.

## Properties

### capabilities?

> `optional` **capabilities**: [`CapabilitySet`](CapabilitySet.md)

Narrow the agent manifest for this run; only supported in isolated mode.

***

### directory?

> `optional` **directory**: `string`

***

### files?

> `optional` **files**: [`Attachment`](Attachment.md)[]

***

### prompt

> **prompt**: `string`

***

### sessionID?

> `optional` **sessionID**: `string`

***

### signal?

> `optional` **signal**: `AbortSignal`
