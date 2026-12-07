[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / FoundryPlugin

# Interface: FoundryPlugin

One installed plugin. A plugin must declare at least one section.

## Properties

### apiVersion

> **apiVersion**: `1`

The contract version accepted by this release.

***

### brokeredTools?

> `optional` **brokeredTools?**: [`BrokeredTool`](BrokeredTool.md)[]

Tools whose handlers run outside the agent container.

***

### id

> **id**: `string`

Stable identity, e.g. "atypica.vertex"; unique across the config.

***

### providerRoutes?

> `optional` **providerRoutes?**: [`ProviderRoute`](ProviderRoute.md)[]

Provider routes contributed by the plugin.

***

### sinks?

> `optional` **sinks?**: [`EventSink`](EventSink.md)[]

Lifecycle event subscribers.
