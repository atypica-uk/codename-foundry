[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / CommandInput

# Interface: CommandInput

The input to a harness-run command.

## Properties

### args?

> `optional` **args?**: readonly `string`[]

***

### command

> **command**: `string`

***

### cwd?

> `optional` **cwd?**: `string`

A path relative to `directory`; defaults to `"."`. An empty string is treated as `"."`.

***

### directory

> **directory**: `string`

The host run directory; `cwd` is resolved relative to it and confined to it.

***

### signal?

> `optional` **signal?**: `AbortSignal`

***

### timeoutMs?

> `optional` **timeoutMs?**: `number`

The command deadline; defaults to [DEFAULT\_GATE\_TIMEOUT\_MS](../variables/DEFAULT_GATE_TIMEOUT_MS.md).
