[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / ProviderRoute

# Interface: ProviderRoute

One provider route contributed by a plugin.

## Properties

### auth

> **auth**: [`ProviderAuth`](../type-aliases/ProviderAuth.md)

How the proxy authenticates the upstream request.

***

### baseURL

> **baseURL**: `string`

The upstream base URL; http(s) only, without credentials, query or fragment.

***

### credential?

> `optional` **credential?**: [`CredentialSource`](../type-aliases/CredentialSource.md)

Required when auth is not `none`; a static key or a refreshing source.

***

### modelPaths

> **modelPaths**: `string`[]

The proxy model paths this route allows.

***

### providerID

> **providerID**: `string`

The providerID used by the model policy and agent descriptors.
