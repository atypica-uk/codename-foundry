[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / removeIsolatedResources

# Function: removeIsolatedResources()

> **removeIsolatedResources**(`options`): `Promise`\<[`RemovedIsolatedResources`](../interfaces/RemovedIsolatedResources.md)\>

Removes one isolated executor's containers, network and IPC directories.

This is the standalone cleanup path for a watchdog in another thread or
process: it uses only the instance ID and the container CLI, and is
best-effort and idempotent. Call it after the owning host is known to be dead;
it does not check whether the owner is still alive.

## Parameters

### options

[`RemoveIsolatedResourcesOptions`](../interfaces/RemoveIsolatedResourcesOptions.md)

## Returns

`Promise`\<[`RemovedIsolatedResources`](../interfaces/RemovedIsolatedResources.md)\>
