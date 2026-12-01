[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / IsolatedRuntimeOptions

# Interface: IsolatedRuntimeOptions

Options for the credential-free container runtime; the network is always internal and executor-owned.

## Properties

### containerCommand?

> `optional` **containerCommand**: `string`

***

### image?

> `optional` **image**: `string`

***

### mode

> **mode**: `"isolated"`

***

### proxy?

> `optional` **proxy**: `object`

#### credentials?

> `optional` **credentials**: `Record`\<`string`, `string`\>

#### providerBaseURLs?

> `optional` **providerBaseURLs**: `Record`\<`string`, `string`\>

***

### workspace?

> `optional` **workspace**: `string`
