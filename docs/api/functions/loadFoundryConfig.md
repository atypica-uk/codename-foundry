[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / loadFoundryConfig

# Function: loadFoundryConfig()

> **loadFoundryConfig**(`options?`): `Promise`\<[`FoundryConfig`](../interfaces/FoundryConfig.md)\>

Loads a `foundry.config.ts` (or `.mts`/`.js`/`.mjs`) project config.

With no `path`, the default filenames are tried in `cwd` (default
`process.cwd()`); parent directories are not searched. The file must
default-export a [FoundryConfig](../interfaces/FoundryConfig.md), usually via `defineConfig`. A relative
`agents` directory is resolved against the config file. The loader validates
the model policy, inline agents and tools, plugins, runtime options, retry
policy and `validateModels`. The module is imported once per process by
Node's module cache.

`.ts`/`.mts`/`.mjs` configs are ESM; a `.js` config follows the nearest
package's module type. Node's built-in TypeScript stripping loads `.ts`
configs, so use plain TypeScript (no enums or namespaces) and explicit
extensions for relative imports. The nearest `package.json` must not declare
`"type": "commonjs"` for a `.ts` config; use `.mts` there.

The config is code and runs with the caller's privileges. A discovered
`foundry.config.*` in an untrusted checkout is repository-controlled code;
pass an explicit trusted path or do not load one. Throws
`FoundryError("INVALID_DESCRIPTOR")` when the file is missing, unreadable,
malformed or fails validation.

## Parameters

### options?

`string` \| [`LoadFoundryConfigOptions`](../interfaces/LoadFoundryConfigOptions.md) = `{}`

## Returns

`Promise`\<[`FoundryConfig`](../interfaces/FoundryConfig.md)\>
