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

This design gives the review artifact a Zod schema, teaches `parseArtifact` to
recover JSON from a fenced block, and makes the workflow gate read
`review.verdict`. A reply that cannot be parsed or validated fails the step,
which fails the run: the gate fails closed.

## 2. Goals

- A schema'd artifact accepts the existing raw-JSON form **or** a single fenced
  JSON block, optionally surrounded by prose.
- The example factory's `review` artifact is `{ verdict, summary, findings }`,
  validated by Zod, and the loop gates on `verdict === "clean"`.
- A malformed, ambiguous or schema-invalid review fails the step with
  `ARTIFACT_VALIDATION_FAILED`; it never counts as a pass.
- Schema-less artifacts are untouched, and raw JSON keeps working.
- Documentation describes the extraction rules and the example verdict.

## 3. Non-Goals

- A new workflow node type or a first-class "verdict" step (approach C).
- Provider structured-output modes.
- Retrying a step after a validation failure, or treating a bad review as
  `changes_requested` so the loop repairs. Issue #28 chose "fails the step".
- JSON5, trailing commas, comments, or single-quoted keys.
- Choosing among several valid JSON blocks: ambiguity fails.
- Exporting the review schema from the package; it stays example-scoped.

## 4. Design

### 4.1 Extraction in `parseArtifact`

When a spec has a `schema`:

1. Try `JSON.parse(output)` on the whole string (current behaviour). On success,
   validate it.
2. Otherwise collect the contents of every fenced block matching
   `` /```(?:json)?\s*([\s\S]*?)```/gi `` and `JSON.parse` each.
   - none parse: fail with `Artifact "<name>" is not valid JSON`
   - exactly one parses: use it
   - more than one parses: fail with `Artifact "<name>" has multiple JSON blocks`
3. Validate the chosen value with `schema.safeParse`; on failure fail with the
   existing `Artifact "<name>" failed schema validation`.

No schema: return the raw output unchanged.

### 4.2 Example verdict

In `examples/review.ts` (replacing `isCleanReview`):

```ts
export const reviewSchema = z.object({
  verdict: z.enum(["clean", "changes_requested"]),
  summary: z.string(),
  findings: z.array(z.string()).default([]),
});
export type ReviewVerdict = z.infer<typeof reviewSchema>;
export function isCleanVerdict(review: unknown): boolean;
```

`isCleanVerdict` validates with `reviewSchema.safeParse` and returns
`verdict === "clean"`; anything else is blocking. It exists so predicates and
prompts do not repeat the shape.

`examples/factory-workflow.ts`:

- `produces: { name: "review", schema: reviewSchema }`
- `until: ({ artifacts }) => isCleanVerdict(artifacts.review)`
- `when: ({ artifacts }) => !isCleanVerdict(artifacts.review)`
- the fix prompt embeds `JSON.stringify(artifacts.review, null, 2)`.

`agents/reviewer.md` and the review prompt ask for a JSON object with exactly
those fields and no surrounding prose (prose around a single fenced block is
still accepted).

### 4.3 Failure semantics

A review that is not parseable, is ambiguous, or does not match the schema
produces a failed step and a failed workflow (`ARTIFACT_VALIDATION_FAILED`), as
any schema'd artifact already does. The loop does not retry it. This is the
fail-closed choice from issue #28.

### 4.4 Compatibility

- Direct JSON remains the first attempt, so existing structured artifacts are
  unaffected.
- Fenced extraction is additive: previously-failing outputs can now succeed.
- Schema-less artifacts and their string values are unchanged.
- The text `STATUS:` convention and `isCleanReview` are removed from the
  example; historical specs/plans keep their records.

## 5. Files

- Modify: `src/orchestration/artifacts.ts` (+ JSDoc for the extraction rules)
- Rewrite: `examples/review.ts` (schema, type, predicate)
- Modify: `examples/factory-workflow.ts`, `agents/reviewer.md`
- Tests: `test/orchestration/artifacts.test.ts`, `test/review.test.ts`,
  `test/factory-workflow.test.ts`
- Docs: `docs/guide/workflows.md` (extraction + failure), `docs/guide/agent-library.md`
- Roadmap: move H2 to Done in the implementation PR

## 6. Testing

Unit (`parseArtifact`): raw JSON; `json` fence; plain fence; prose around one
fence; two parseable fences fail as ambiguous; zero fences fail as not JSON;
schema mismatch fails; schema-less pass-through unchanged.

Unit (`reviewSchema`): valid clean/changes_requested verdicts; default
`findings`; predicate is false for text, malformed objects and unknown verdicts.

Workflow (fake `Foundry`): clean verdict converges in one iteration with no fix;
`changes_requested` runs three iterations with `converged: false`; a malformed
review fails the workflow with `ARTIFACT_VALIDATION_FAILED`.

## 7. Decisions and Risks

- **Ambiguity fails** rather than picking the last/first block: a workflow must
  not guess which object was the verdict.
- **Failing the step is deliberate**: a retry needs a budget and a policy
  (H3/H10), and silently treating a bad verdict as "changes_requested" would
  hide a broken reviewer prompt.
- **Prose around JSON is tolerated** only when it sits outside a single fenced
  block; a bare JSON object embedded in a sentence still fails.
- **Risk:** a model that emits JSON without a fence but with trailing prose now
  fails where a looser scanner would succeed. Accepted: the prompt asks for
  JSON only, and the failure is explicit and testable.
