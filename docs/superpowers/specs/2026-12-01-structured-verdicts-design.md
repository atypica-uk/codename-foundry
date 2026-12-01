# Structured Verdicts — Design

**Date:** 2026-12-01
**Status:** Proposed
**Roadmap item:** H2
**Supersedes (in part):** orchestration design §8 "Structured output acquisition"

---

## 1. Intent

The factory currently decides whether a review passed by matching text: the final
line must be `STATUS: CLEAN`. That is a convention, not a contract — the workflow
cannot tell a verdict from a sentence that happens to contain one, and the
review's findings are only usable as free text.

This design gives the review artifact a Zod schema, lets `parseArtifact` recover
JSON from a fenced block, and makes the workflow gate read `review.verdict`. A
reply that cannot be parsed or validated fails the step, which fails the run:
the gate fails closed.

## 2. Goals

- A schema'd artifact accepts raw JSON **or** exactly one fenced JSON block.
- The example factory's `review` artifact is `{ verdict, summary, findings }`,
  validated by Zod, and the loop gates on `verdict === "clean"`.
- A malformed or schema-invalid review fails the step with
  `ARTIFACT_VALIDATION_FAILED`; it never counts as a pass.
- Schema-less artifacts are untouched, and raw JSON keeps working.
- Documentation describes the accepted output shapes and the example verdict.

## 3. Non-Goals

- A new workflow node type or a first-class "verdict" step (approach C).
- Provider structured-output modes.
- Retrying a step after a validation failure, or treating a bad review as
  `changes_requested` so the loop repairs. Issue #28 chose "fails the step".
- JSON5, trailing commas, comments, or single-quoted keys.
- Prose before or after a fenced block, or fence dialects other than
  ```` ``` ```` / ```` ```json ````.
- Exporting the review schema from the package; it stays example-scoped.

## 4. Design

### 4.1 Extraction in `parseArtifact`

Only when a spec has a `schema`. Accept exactly one of two shapes, after
trimming surrounding whitespace:

1. **The whole output is one JSON value.** `JSON.parse` it.
2. **The whole output is one fenced block and nothing else.** The opening fence
   must be the first line and the closing fence the last; nothing may precede or
   follow it except whitespace. Parse the block's contents with `JSON.parse`.
   Accept ```` ``` ```` and ```` ```json ```` openers (case-insensitive).

Anything else — prose before or after a fence, raw JSON plus a fence, two
fences, an unsupported dialect — fails with
`Artifact "<name>" is not valid JSON`.

The chosen value is then validated by `schema.safeParse`. On failure the message
is `Artifact "<name>" failed schema validation: <first issue path>: <message>`
(the path is omitted for a root-level issue) so a non-streaming caller can see
which field broke the gate. The raw model output is not attached to the error.

This is deliberately stricter than "find the first JSON blob": a quoted example
in the reviewer's prose must never be mistaken for the verdict, and a workflow
must not guess among candidates. A bare JSON object embedded in a sentence also
fails.

No schema: return the raw output unchanged.

### 4.2 Example verdict

In `examples/review.ts` (replacing `isCleanReview`):

```ts
export const reviewSchema = z.object({
  verdict: z.enum(["clean", "changes_requested"]),
  summary: z.string(),
  findings: z.array(z.string()).default(() => []),
});
export type ReviewVerdict = z.infer<typeof reviewSchema>;
export function isCleanVerdict(review: unknown): boolean;
```

`isCleanVerdict` validates with `reviewSchema.safeParse` and returns
`verdict === "clean"`; anything else is blocking. `ReviewVerdict` is exported for
consumers of the example. Zod strips unknown keys, and `verdict` wins even if
`findings` is non-empty.

`examples/factory-workflow.ts`:

- `produces: { name: "review", schema: reviewSchema }`
- `until: ({ artifacts }) => isCleanVerdict(artifacts.review)`
- `when: ({ artifacts }) => !isCleanVerdict(artifacts.review)`
- the fix prompt embeds `JSON.stringify(artifacts.review, null, 2)`.

`defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict)` takes its
package surface and verdict helpers as parameters. This is not ceremony:
`examples/factory-workflow.ts` is typechecked by both tsconfigs, so a
`./review.ts` import is illegal under `tsconfig.json`, while dropping the
extension breaks Node ESM when `examples/factory.ts` runs.

`agents/reviewer.md` and the review prompt ask for a single JSON object with
exactly those fields, either bare or in one fenced block, with nothing else on
the line/around it, and no other code fences or JSON examples in the reply.

### 4.3 Failure semantics

A review that is not parseable or does not match the schema produces a failed
step and a rejected run (`ARTIFACT_VALIDATION_FAILED`), as any schema'd artifact
already does. The loop does not retry it. This is the fail-closed choice from
issue #28.

"Fail closed" does **not** mean an exhausted loop fails: three
`changes_requested` reviews leave `status: "completed"` with
`loops.review.converged: false`, by existing design. The guide tells automation
to check `converged`.

### 4.4 Compatibility

- Direct JSON remains the first attempt, so existing structured artifacts are
  unaffected.
- Fenced-only output is newly accepted; prose around a fence is not.
- Schema-less artifacts and their string values are unchanged.
- The text `STATUS:` convention and `isCleanReview` are removed from the
  example; historical specs/plans keep their records.

## 5. Files

- Modify: `src/orchestration/artifacts.ts` (+ private extraction helper)
- Rewrite: `examples/review.ts` (schema, type, predicate)
- Modify: `examples/factory-workflow.ts`, `examples/factory.ts`,
  `agents/reviewer.md`
- Tests: `test/orchestration/artifacts.test.ts`, `test/review.test.ts`,
  `test/factory-workflow.test.ts`, `test/integration/factory.test.ts`
- Docs: `docs/guide/workflows.md`, `docs/guide/agent-library.md`,
  `docs/guide/control-flow.md`, `docs/guide/runtime.md` (error meaning)
- Roadmap: move H2 to Done in the implementation PR

## 6. Testing

Unit (`parseArtifact`): raw JSON; JSON fenced block with nothing outside it;
plain fence; CRLF and surrounding whitespace; prose before or after a fence
fails; raw JSON plus a fence fails; two fences fail; schema mismatch reports the
failing path; schema-less pass-through unchanged.

Unit (`reviewSchema`): valid clean/changes_requested verdicts; default
`findings`; predicate is false for text, malformed objects and unknown verdicts.

Workflow (fake `Foundry`): clean verdict converges in one iteration with no fix;
`changes_requested` runs three iterations with `converged: false`; a malformed
review fails the run with `ARTIFACT_VALIDATION_FAILED`; a quoted clean example
followed by prose is not clean.

## 7. Decisions and Risks

- **No prose around the fence** removes the quoted-example ambiguity at the cost
  of rejecting chatty output. The prompt asks for bare JSON or one bare fence;
  anything else fails loudly rather than passing silently.
- **Residual risk:** an output that is *only* a quoted verdict — bare or one bare
  fence, with no surrounding prose — is indistinguishable from the real thing.
  The prompt therefore carries no concrete JSON example to copy.
- **Failing the step is deliberate**: a retry needs a budget and a policy
  (H3/H10), and silently treating a bad verdict as "changes_requested" would
  hide a broken reviewer prompt.
- **Risk:** a model that insists on a preamble makes every run fail. This is
  visible, testable and cheap to correct in the prompt; a quoted clean block
  passing as the real verdict is neither visible nor safe.
- **Zod defaults:** `findings` uses `.default(() => [])` so parses do not share
  one array instance.
