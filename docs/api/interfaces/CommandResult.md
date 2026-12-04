[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / CommandResult

# Interface: CommandResult

The structured result of a harness-run command.

## Properties

### args

> **args**: `string`[]

***

### command

> **command**: `string`

***

### cwd

> **cwd**: `string`

Always the relative cwd, never a host or container path.

***

### durationMs

> **durationMs**: `number`

***

### exitCode

> **exitCode**: `null` \| `number`

***

### signal

> **signal**: `null` \| `string`

***

### stderr

> **stderr**: `string`

***

### stdout

> **stdout**: `string`

***

### timedOut

> **timedOut**: `boolean`

***

### truncated

> **truncated**: `object`

#### stderr

> **stderr**: `boolean`

#### stdout

> **stdout**: `boolean`
