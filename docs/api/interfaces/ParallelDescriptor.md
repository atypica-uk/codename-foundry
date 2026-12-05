[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / ParallelDescriptor

# Interface: ParallelDescriptor

A parallel node: runs its branches concurrently and waits for all to settle.

## Properties

### id

> **id**: `string`

***

### steps

> **steps**: [`ParallelStep`](../type-aliases/ParallelStep.md)[]

Branches are agent steps or verify nodes. A verify branch reads only
findings available before the group and runs its verifier pool inside the
branch. Branches share the workflow's remaining budget at group start, so
the group can overshoot by the runs already in flight.

***

### type

> **type**: `"parallel"`
