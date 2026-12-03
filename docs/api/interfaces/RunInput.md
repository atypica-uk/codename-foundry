[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / RunInput

# Interface: RunInput

Input to a single agent run.

## Properties

### budget?

> `optional` **budget**: [`Budget`](Budget.md)

Limits applied to the whole run, including retries and model fallback.

***

### capabilities?

> `optional` **capabilities**: [`CapabilitySet`](CapabilitySet.md)

Narrow the agent manifest for this run; only supported in isolated mode.

***

### capture?

> `optional` **capture**: [`RepoCapture`](../type-aliases/RepoCapture.md)[] \| `"all"`

Capture repository state after a successful run; only supported in
isolated mode. `"all"` selects every field.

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
