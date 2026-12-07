[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / CredentialSource

# Type Alias: CredentialSource

> **CredentialSource** = `string` \| \{ `getToken`(`context`): `Promise`\<\{ `expiresAt?`: `Date`; `token`: `string`; \}\>; \}

A static API key, or a host-side source that can mint and refresh a token.
