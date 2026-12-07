[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / ProviderAuth

# Type Alias: ProviderAuth

> **ProviderAuth** = \{ `type`: `"bearer"`; \} \| \{ `header`: `string`; `headers?`: `Record`\<`string`, `string`\>; `type`: `"header"`; \} \| \{ `parameter`: `string`; `type`: `"query"`; \} \| \{ `type`: `"none"`; \}

The auth scheme the isolated proxy uses for one provider route.
