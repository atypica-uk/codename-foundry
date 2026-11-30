[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / WorkflowResult

# Interface: WorkflowResult

Defined in: [src/orchestration/events.ts:7](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/events.ts#L7)

The result of a workflow run.

## Properties

### artifacts

> **artifacts**: `Record`\<`string`, `unknown`\>

Defined in: [src/orchestration/events.ts:10](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/events.ts#L10)

***

### loops?

> `optional` **loops**: `Record`\<`string`, \{ `converged`: `boolean`; `iterations`: `number`; \}\>

Defined in: [src/orchestration/events.ts:12](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/events.ts#L12)

***

### output

> **output**: `unknown`

Defined in: [src/orchestration/events.ts:11](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/events.ts#L11)

***

### status

> **status**: `"completed"` \| `"aborted"`

Defined in: [src/orchestration/events.ts:9](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/events.ts#L9)

***

### workflowID

> **workflowID**: `string`

Defined in: [src/orchestration/events.ts:8](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/events.ts#L8)
