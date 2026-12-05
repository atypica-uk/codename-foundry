[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / RuntimeOptions

# Type Alias: RuntimeOptions

> **RuntimeOptions** = \{ `mode`: `"embedded"`; \} \| \{ `baseURL`: `string`; `headers?`: `Record`\<`string`, `string`\>; `mode`: `"client"`; \} \| [`IsolatedRuntimeOptions`](../interfaces/IsolatedRuntimeOptions.md)

How the foundation connects to OpenCode: an embedded in-process host, a client to an external server, or an isolated container.
