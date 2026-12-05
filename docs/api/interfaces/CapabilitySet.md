[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / CapabilitySet

# Interface: CapabilitySet

A narrow-only set of capabilities for a run or workflow step.

Every field restricts the agent manifest; nothing widens it. Omitted fields
are unconstrained by the capability (the manifest still applies), while an
empty `tools` or `paths` array denies all tools or file paths respectively.

## Properties

### allowShell?

> `optional` **allowShell?**: `boolean`

Set to `false` to remove the `shell` tool for the session.

***

### paths?

> `optional` **paths?**: readonly `string`[]

Absolute host path roots the session may access with file tools; omitted means the run directory.

***

### tools?

> `optional` **tools?**: readonly `string`[]

The tools the session may use, intersected with the agent manifest allowlist.
