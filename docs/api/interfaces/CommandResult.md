[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / CommandResult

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

> **exitCode**: `number` \| `null`

***

### signal

> **signal**: `string` \| `null`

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
