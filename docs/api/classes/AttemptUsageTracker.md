[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / AttemptUsageTracker

# Class: AttemptUsageTracker

Tracks one attempt's usage from raw session events.

Cumulative `session.usage.updated` values are deltas against the baseline.
When the baseline is unavailable, the first cumulative value becomes the
baseline so the initial delta is zero. Step, recorded and failed-step values
form a fallback sum. Every field is the monotonic maximum of the sources.

## Constructors

### new AttemptUsageTracker()

> **new AttemptUsageTracker**(`baseline`): [`AttemptUsageTracker`](AttemptUsageTracker.md)

#### Parameters

##### baseline

`undefined` | [`SessionUsage`](../interfaces/SessionUsage.md)

#### Returns

[`AttemptUsageTracker`](AttemptUsageTracker.md)

## Methods

### observe()

> **observe**(`raw`): `void`

Records a raw session event; callers must already have filtered by session.

#### Parameters

##### raw

[`RawEvent`](../interfaces/RawEvent.md)

#### Returns

`void`

***

### reconcile()

> **reconcile**(`final`): [`RunUsage`](../interfaces/RunUsage.md)

Reconciles the attempt with a final cumulative session value, taking the
maximum of the final delta, the live snapshot and the fallback sum.

#### Parameters

##### final

`undefined` | [`SessionUsage`](../interfaces/SessionUsage.md)

#### Returns

[`RunUsage`](../interfaces/RunUsage.md)

***

### snapshot()

> **snapshot**(): [`RunUsage`](../interfaces/RunUsage.md)

Returns the usage observed so far, with every field at its monotonic maximum.

#### Returns

[`RunUsage`](../interfaces/RunUsage.md)
