[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / WorkflowEvent

# Type Alias: WorkflowEvent

> **WorkflowEvent**: \{ `runID`: `string`; `type`: `"workflow.started"`; `workflowID`: `string`; \} \| \{ `agentID`: `string`; `iteration`: `number`; `loopID`: `string`; `parallelID`: `string`; `stepID`: `string`; `type`: `"step.started"`; `workflowID`: `string`; \} \| \{ `event`: [`FoundryEvent`](FoundryEvent.md); `iteration`: `number`; `loopID`: `string`; `parallelID`: `string`; `stepID`: `string`; `type`: `"step.event"`; `workflowID`: `string`; \} \| \{ `artifact`: \{ `name`: `string`; `value`: `unknown`; \}; `iteration`: `number`; `loopID`: `string`; `parallelID`: `string`; `stepID`: `string`; `type`: `"step.completed"`; `workflowID`: `string`; \} \| \{ `artifact`: \{ `name`: `string`; `value`: `unknown`; \}; `iteration`: `number`; `loopID`: `string`; `stepID`: `string`; `type`: `"artifact.captured"`; `workflowID`: `string`; \} \| \{ `iteration`: `number`; `loopID`: `string`; `parallelID`: `string`; `stepID`: `string`; `type`: `"step.skipped"`; `workflowID`: `string`; \} \| \{ `error`: [`WorkflowError`](../classes/WorkflowError.md); `iteration`: `number`; `loopID`: `string`; `parallelID`: `string`; `stepID`: `string`; `type`: `"step.failed"`; `workflowID`: `string`; \} \| \{ `loopID`: `string`; `type`: `"loop.started"`; `workflowID`: `string`; \} \| \{ `iteration`: `number`; `loopID`: `string`; `type`: `"loop.iteration"`; `workflowID`: `string`; \} \| \{ `converged`: `boolean`; `iterations`: `number`; `loopID`: `string`; `type`: `"loop.completed"`; `workflowID`: `string`; \} \| \{ `parallelID`: `string`; `type`: `"parallel.started"`; `workflowID`: `string`; \} \| \{ `branches`: `number`; `failed`: `number`; `parallelID`: `string`; `type`: `"parallel.completed"`; `workflowID`: `string`; \} \| \{ `result`: [`WorkflowResult`](../interfaces/WorkflowResult.md); `type`: `"workflow.completed"`; `workflowID`: `string`; \} \| \{ `error`: [`WorkflowError`](../classes/WorkflowError.md); `type`: `"workflow.failed"`; `workflowID`: `string`; \}

The canonical stream of workflow events (steps, loops, parallel groups, terminal result).
