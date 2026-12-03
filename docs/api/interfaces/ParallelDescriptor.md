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

> **steps**: [`StepDescriptor`](StepDescriptor.md)[]

Branches share the workflow's remaining budget at group start, so the group
can overshoot by the runs already in flight.

***

### type

> **type**: `"parallel"`
