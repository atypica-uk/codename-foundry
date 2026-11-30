[**@foundry/core**](../README.md)

***

[@foundry/core](../README.md) / WorkflowError

# Class: WorkflowError

Defined in: [src/orchestration/errors.ts:8](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/errors.ts#L8)

A workflow error: a `FoundryError` carrying the failing `stepID` when known.

## Extends

- [`FoundryError`](FoundryError.md)

## Constructors

### new WorkflowError()

> **new WorkflowError**(`options`): [`WorkflowError`](WorkflowError.md)

Defined in: [src/orchestration/errors.ts:11](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/errors.ts#L11)

#### Parameters

##### options

`WorkflowErrorOptions`

#### Returns

[`WorkflowError`](WorkflowError.md)

#### Overrides

[`FoundryError`](FoundryError.md).[`constructor`](FoundryError.md#constructors)

## Properties

### ~effect/ErrorReporter/attributes?

> `readonly` `optional` **~effect/ErrorReporter/attributes**: `ReadonlyRecord`\<`string`, `unknown`\>

Defined in: node\_modules/.pnpm/effect@4.1.0/node\_modules/effect/dist/ErrorReporter.d.ts:285

Attach extra key/value metadata to this error.

#### Stability

unstable

#### Since

4.0.0

#### Inherited from

[`FoundryError`](FoundryError.md).[`~effect/ErrorReporter/attributes`](FoundryError.md#~effect/errorreporter/attributes)

***

### ~effect/ErrorReporter/ignore?

> `readonly` `optional` **~effect/ErrorReporter/ignore**: `boolean`

Defined in: node\_modules/.pnpm/effect@4.1.0/node\_modules/effect/dist/ErrorReporter.d.ts:271

Suppress reports for this error.

#### Stability

unstable

#### Since

4.0.0

#### Inherited from

[`FoundryError`](FoundryError.md).[`~effect/ErrorReporter/ignore`](FoundryError.md#~effect/errorreporter/ignore)

***

### ~effect/ErrorReporter/severity?

> `readonly` `optional` **~effect/ErrorReporter/severity**: `Severity`

Defined in: node\_modules/.pnpm/effect@4.1.0/node\_modules/effect/dist/ErrorReporter.d.ts:278

Override the severity level for this error.

#### Stability

unstable

#### Since

4.0.0

#### Inherited from

[`FoundryError`](FoundryError.md).[`~effect/ErrorReporter/severity`](FoundryError.md#~effect/errorreporter/severity)

***

### ~effect/Runtime/errorExitCode?

> `readonly` `optional` **~effect/Runtime/errorExitCode**: `number`

Defined in: node\_modules/.pnpm/effect@4.1.0/node\_modules/effect/dist/Runtime.d.ts:176

#### Inherited from

[`FoundryError`](FoundryError.md).[`~effect/Runtime/errorExitCode`](FoundryError.md#~effect/runtime/errorexitcode)

***

### ~effect/Runtime/errorReported?

> `readonly` `optional` **~effect/Runtime/errorReported**: `boolean`

Defined in: node\_modules/.pnpm/effect@4.1.0/node\_modules/effect/dist/Runtime.d.ts:177

#### Inherited from

[`FoundryError`](FoundryError.md).[`~effect/Runtime/errorReported`](FoundryError.md#~effect/runtime/errorreported)

***

### cause?

> `optional` **cause**: `unknown`

Defined in: node\_modules/.pnpm/typescript@5.9.3/node\_modules/typescript/lib/lib.es2022.error.d.ts:26

#### Inherited from

[`FoundryError`](FoundryError.md).[`cause`](FoundryError.md#cause)

***

### code

> `readonly` **code**: [`FoundryErrorCode`](../type-aliases/FoundryErrorCode.md)

Defined in: [src/runtime/errors.ts:23](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/runtime/errors.ts#L23)

#### Inherited from

[`FoundryError`](FoundryError.md).[`code`](FoundryError.md#code)

***

### details?

> `readonly` `optional` **details**: [`Json`](../type-aliases/Json.md)

Defined in: [src/runtime/errors.ts:24](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/runtime/errors.ts#L24)

#### Inherited from

[`FoundryError`](FoundryError.md).[`details`](FoundryError.md#details)

***

### message

> **message**: `string`

Defined in: node\_modules/.pnpm/typescript@5.9.3/node\_modules/typescript/lib/lib.es5.d.ts:1077

#### Inherited from

[`FoundryError`](FoundryError.md).[`message`](FoundryError.md#message)

***

### name

> **name**: `string`

Defined in: node\_modules/.pnpm/typescript@5.9.3/node\_modules/typescript/lib/lib.es5.d.ts:1076

#### Inherited from

[`FoundryError`](FoundryError.md).[`name`](FoundryError.md#name)

***

### retryable

> `readonly` **retryable**: `boolean`

Defined in: [src/runtime/errors.ts:25](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/runtime/errors.ts#L25)

#### Inherited from

[`FoundryError`](FoundryError.md).[`retryable`](FoundryError.md#retryable)

***

### stack?

> `optional` **stack**: `string`

Defined in: node\_modules/.pnpm/typescript@5.9.3/node\_modules/typescript/lib/lib.es5.d.ts:1078

#### Inherited from

[`FoundryError`](FoundryError.md).[`stack`](FoundryError.md#stack)

***

### stepID?

> `readonly` `optional` **stepID**: `string`

Defined in: [src/orchestration/errors.ts:9](https://github.com/atypica-uk/codename-foundry/blob/f079f2173fc40734fec85a47415a7c7d33baf853/src/orchestration/errors.ts#L9)

***

### stackTraceLimit

> `static` **stackTraceLimit**: `number`

Defined in: node\_modules/.pnpm/@types+node@26.6.11/node\_modules/@types/node/globals.d.ts:67

The `Error.stackTraceLimit` property specifies the number of stack frames
collected by a stack trace (whether generated by `new Error().stack` or
`Error.captureStackTrace(obj)`).

The default value is `10` but may be set to any valid JavaScript number. Changes
will affect any stack trace captured _after_ the value has been changed.

If set to a non-number value, or set to a negative number, stack traces will
not capture any frames.

#### Inherited from

[`FoundryError`](FoundryError.md).[`stackTraceLimit`](FoundryError.md#stacktracelimit)

## Methods

### captureStackTrace()

> `static` **captureStackTrace**(`targetObject`, `constructorOpt`?): `void`

Defined in: node\_modules/.pnpm/@types+node@26.6.11/node\_modules/@types/node/globals.d.ts:51

Creates a `.stack` property on `targetObject`, which when accessed returns
a string representing the location in the code at which
`Error.captureStackTrace()` was called.

```js
const myObject = {};
Error.captureStackTrace(myObject);
myObject.stack;  // Similar to `new Error().stack`
```

The first line of the trace will be prefixed with
`${myObject.name}: ${myObject.message}`.

The optional `constructorOpt` argument accepts a function. If given, all frames
above `constructorOpt`, including `constructorOpt`, will be omitted from the
generated stack trace.

The `constructorOpt` argument is useful for hiding implementation
details of error generation from the user. For instance:

```js
function a() {
  b();
}

function b() {
  c();
}

function c() {
  // Create an error without stack trace to avoid calculating the stack trace twice.
  const { stackTraceLimit } = Error;
  Error.stackTraceLimit = 0;
  const error = new Error();
  Error.stackTraceLimit = stackTraceLimit;

  // Capture the stack trace above function b
  Error.captureStackTrace(error, b); // Neither function c, nor b is included in the stack trace
  throw error;
}

a();
```

#### Parameters

##### targetObject

`object`

##### constructorOpt?

`Function`

#### Returns

`void`

#### Inherited from

[`FoundryError`](FoundryError.md).[`captureStackTrace`](FoundryError.md#capturestacktrace)

***

### prepareStackTrace()

> `static` **prepareStackTrace**(`err`, `stackTraces`): `any`

Defined in: node\_modules/.pnpm/@types+node@26.6.11/node\_modules/@types/node/globals.d.ts:55

#### Parameters

##### err

`Error`

##### stackTraces

`CallSite`[]

#### Returns

`any`

#### See

https://v8.dev/docs/stack-trace-api#customizing-stack-traces

#### Inherited from

[`FoundryError`](FoundryError.md).[`prepareStackTrace`](FoundryError.md#preparestacktrace)
