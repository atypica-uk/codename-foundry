[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / RuntimeOptions

# Type Alias: RuntimeOptions

> **RuntimeOptions** = \{ `captureSandbox?`: [`HostCaptureOptions`](../interfaces/HostCaptureOptions.md); `mode`: `"embedded"`; \} \| \{ `baseURL`: `string`; `captureSandbox?`: [`HostCaptureOptions`](../interfaces/HostCaptureOptions.md); `headers?`: `Record`\<`string`, `string`\>; `mode`: `"client"`; \} \| [`IsolatedRuntimeOptions`](../interfaces/IsolatedRuntimeOptions.md)

How the foundation connects to OpenCode: an embedded in-process host, a client to an external server, or an isolated container.
