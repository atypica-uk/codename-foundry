# Structured Verdicts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the factory's text review gate with a Zod-validated verdict artifact, and allow an artifact to be the whole output or one bare fenced block.

**Architecture:** `parseArtifact` accepts raw JSON or exactly one fenced block that spans the whole output, only when a schema is present. The example factory's `review` artifact becomes `{ verdict, summary, findings }`; the loop gates on `verdict` and the fix prompt serializes the object. A bad review fails the step, which rejects the run.

**Tech Stack:** TypeScript, Zod 4 (existing dependency), Vitest, mise.

**Spec:** `docs/superpowers/specs/2026-12-01-structured-verdicts-design.md`

## Global Constraints

- No comments in `src/` except JSDoc on exported symbols.
- No new dependencies; Zod is already a dependency (`zod@4.6.7`).
- Direct `JSON.parse` of the trimmed output is attempted first; the fenced form is accepted only when the *entire* trimmed output is one fenced block (opening fence first line, closing fence last).
- Prose before or after a fence, raw JSON plus a fence, two fences, or a fence inside a string all fail as `Artifact "<name>" is not valid JSON`.
- Schema failure message: `Artifact "<name>" failed schema validation: <path>: <message>` using the first Zod issue.
- Schema-less artifacts return the raw string unchanged.
- A parse/validation failure must fail the step (`ARTIFACT_VALIDATION_FAILED`), never count as clean.
- The review object is `{ verdict: "clean" | "changes_requested", summary: string, findings: string[] }` with `findings` defaulting to a fresh `[]`.
- Run tasks with `mise`; every task ends with a green commit.

## Review Focus

- A quoted, schema-valid clean block inside prose must not become the verdict (prose before or after fails).
- Prose before or after a fence, raw JSON plus a fence, or two fences must fail.
- Fence label variants (```` ```json ````, plain ```` ``` ````), CRLF and surrounding whitespace.
- Schema-less artifacts containing fences or JSON-looking text must pass through untouched.
- `findings` must default to a fresh array through schema validation, not in the prompt.
- The fix prompt must embed the serialized verdict object, never `[object Object]`.
- A malformed review must reject the run with `ARTIFACT_VALIDATION_FAILED`, not be treated as `changes_requested`.
- An exhausted loop (3 × `changes_requested`) still completes with `converged: false`; docs must say so.

---

### Task 1: Strict fenced-JSON extraction in `parseArtifact`

**Files:**
- Modify: `src/orchestration/artifacts.ts`
- Test: `test/orchestration/artifacts.test.ts`

**Interfaces:**
- Produces: unchanged `parseArtifact(spec, output)` signature. A private helper `extractStructured(value: string): { found: true; value: unknown } | { found: false }` may be used; the artifact name stays in `parseArtifact` so messages can include it.

- [ ] **Step 1: Add the failing tests**

Append to `test/orchestration/artifacts.test.ts`:

```ts
it("parses a fenced block that is the whole output", () => {
  const spec = { name: "plan", schema: z.object({ title: z.string() }) };
  expect(parseArtifact(spec, '```json\n{"title":"x"}\n```')).toEqual({ ok: true, value: { title: "x" } });
});

it("parses a plain fenced block with surrounding whitespace and CRLF", () => {
  const spec = { name: "plan", schema: z.object({ title: z.string() }) };
  expect(parseArtifact(spec, '\r\n```\r\n{"title":"x"}\r\n```\r\n')).toEqual({
    ok: true,
    value: { title: "x" },
  });
});

it("rejects prose before the fenced block", () => {
  const spec = { name: "plan", schema: z.object({ title: z.string() }) };
  const result = parseArtifact(spec, 'Here is the plan:\n```json\n{"title":"x"}\n```');
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.message).toContain("is not valid JSON");
});

it("rejects prose after the fenced block", () => {
  const spec = { name: "plan", schema: z.object({ title: z.string() }) };
  const result = parseArtifact(spec, '```json\n{"title":"x"}\n```\nDone.');
  expect(result.ok).toBe(false);
});

it("rejects raw JSON followed by a fenced block", () => {
  const spec = { name: "plan", schema: z.object({ title: z.string() }) };
  const result = parseArtifact(spec, '{"title":"a"}\n```json\n{"title":"b"}\n```');
  expect(result.ok).toBe(false);
});

it("rejects two fenced blocks", () => {
  const spec = { name: "plan", schema: z.object({ title: z.string() }) };
  const result = parseArtifact(spec, '```json\n{"title":"a"}\n```\n```json\n{"title":"b"}\n```');
  expect(result.ok).toBe(false);
});

it("reports the failing field on schema mismatch", () => {
  const spec = { name: "plan", schema: z.object({ title: z.string() }) };
  const result = parseArtifact(spec, '{"title":1}');
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.message).toContain("title");
});

it("leaves schema-less output untouched even when it contains fences", () => {
  const output = '```json\n{"title":"x"}\n```';
  expect(parseArtifact({ name: "a" }, output)).toEqual({ ok: true, value: output });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run test/orchestration/artifacts.test.ts`
Expected: the new fenced tests fail; the schema-mismatch path assertion fails.

- [ ] **Step 3: Implement extraction in `src/orchestration/artifacts.ts`**

When `spec.schema` is set: `JSON.parse(output.trim())`; on failure test
`` /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i `` against the trimmed output and
parse capture 1. No match, or a parse failure, is
`Artifact "<name>" is not valid JSON`. Then `schema.safeParse`; on failure format
`Artifact "<name>" failed schema validation: <issue.path.join(".")>: <issue.message>`
using `result.error.issues[0]`, omitting the path segment when it is empty. Keep
the helper name-free and let `parseArtifact` format messages.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm exec vitest run test/orchestration/artifacts.test.ts`
Expected: pass.

- [ ] **Step 5: Run the suite and commit**

Run: `mise run test && mise run typecheck`

```bash
git add src/orchestration/artifacts.ts test/orchestration/artifacts.test.ts
git commit -m "feat(orchestration): accept a single bare fenced json artifact"
```

---

### Task 2: Review schema and predicate (keep the old predicate for one task)

**Files:**
- Modify: `examples/review.ts` (add; do not remove `isCleanReview` yet)
- Test: `test/review.test.ts` (append)

**Interfaces:**
- Produces: `reviewSchema` (Zod object), `ReviewVerdict` (`z.infer`), `isCleanVerdict(review: unknown): boolean`. `isCleanReview` remains until Task 3 so the tree stays green.

- [ ] **Step 1: Add the failing tests**

Append to `test/review.test.ts`:

```ts
describe("reviewSchema", () => {
  it("accepts a clean verdict and defaults findings to a fresh array", () => {
    const a = reviewSchema.parse({ verdict: "clean", summary: "ok" });
    const b = reviewSchema.parse({ verdict: "clean", summary: "ok" });
    expect(a).toEqual({ verdict: "clean", summary: "ok", findings: [] });
    expect(a.findings).not.toBe(b.findings);
  });

  it("accepts a changes_requested verdict with findings", () => {
    expect(
      reviewSchema.parse({ verdict: "changes_requested", summary: "no", findings: ["fix it"] }),
    ).toEqual({ verdict: "changes_requested", summary: "no", findings: ["fix it"] });
  });

  it("rejects unknown verdicts and missing summaries", () => {
    expect(reviewSchema.safeParse({ verdict: "cleanish", summary: "ok" }).success).toBe(false);
    expect(reviewSchema.safeParse({ verdict: "clean" }).success).toBe(false);
  });
});

describe("isCleanVerdict", () => {
  it("is true only for a valid clean verdict", () => {
    expect(isCleanVerdict({ verdict: "clean", summary: "ok", findings: [] })).toBe(true);
  });

  it("is false for changes_requested, text, malformed objects and old markers", () => {
    expect(isCleanVerdict({ verdict: "changes_requested", summary: "no", findings: [] })).toBe(false);
    expect(isCleanVerdict("STATUS: CLEAN")).toBe(false);
    expect(isCleanVerdict({ verdict: "clean" })).toBe(false);
    expect(isCleanVerdict(undefined)).toBe(false);
  });
});
```

Update the import to `import { isCleanReview, isCleanVerdict, reviewSchema } from "../examples/review";`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run test/review.test.ts`
Expected: FAIL — `reviewSchema` and `isCleanVerdict` are not exported.

- [ ] **Step 3: Add to `examples/review.ts`**

```ts
import { z } from "zod";

export const reviewSchema = z.object({
  verdict: z.enum(["clean", "changes_requested"]),
  summary: z.string(),
  findings: z.array(z.string()).default(() => []),
});

export type ReviewVerdict = z.infer<typeof reviewSchema>;

export function isCleanVerdict(review: unknown): boolean {
  const parsed = reviewSchema.safeParse(review);
  return parsed.success && parsed.data.verdict === "clean";
}
```

Leave `isCleanReview` in place.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm exec vitest run test/review.test.ts && mise run typecheck`
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add examples/review.ts test/review.test.ts
git commit -m "feat: add a zod review verdict schema"
```

---

### Task 3: Wire the factory, agent and docs

**Files:**
- Modify: `examples/factory-workflow.ts`, `examples/factory.ts`
- Modify: `agents/reviewer.md`
- Modify: `test/factory-workflow.test.ts`, `test/integration/factory.test.ts`
- Modify: `examples/review.ts` (remove the old predicate)
- Modify: `test/review.test.ts` (remove the old predicate's tests)
- Modify: `docs/guide/workflows.md`, `docs/guide/agent-library.md`,
  `docs/guide/control-flow.md`, `docs/guide/runtime.md`, `docs/roadmap.md`

**Interfaces:**
- Consumes: `reviewSchema`, `ReviewVerdict`, `isCleanVerdict` from Task 2; strict extraction from Task 1.
- Produces: `defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict)`; the factory `review` artifact is a `ReviewVerdict`.

- [ ] **Step 1: Update the workflow and integration tests to the structured contract**

In `test/factory-workflow.test.ts`:

- import `reviewSchema` alongside `isCleanVerdict`;
- call `defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict)`;
- clean review: `'```json\n{"verdict":"clean","summary":"ok"}\n```'` (fenced-only, so it also exercises Task 1);
- blocking review: `'{"verdict":"changes_requested","summary":"no","findings":["fix it"]}'`, still 3 iterations, `converged:false`, 4 engineer calls;
- port the #37 regression: a payload that quotes a clean verdict inside prose (e.g. `'The shape is:\n```json\n{"verdict":"clean","summary":"ok"}\n```\n\nThis needs changes.'`) must reject the run with `ARTIFACT_VALIDATION_FAILED`;
- add:

```ts
it("fails the run when the review is not a valid verdict", async () => {
  const { foundry } = scriptedFoundry(["not json"]);
  await expect(
    runWorkflow(foundry, defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict), { prompt: "go" }),
  ).rejects.toMatchObject({ code: "ARTIFACT_VALIDATION_FAILED" });
});
```

- rewrite the first test ("keeps iterating when the echoed prompt mentions the clean marker") to use the blocking JSON payload so it still proves 4 engineer calls;
- add a test that a clean verdict whose `summary` mentions `CHANGES_REQUESTED` still converges in 1 iteration with 1 engineer call;
- delete the old test "does not run fix for a clean final line whose body mentions CHANGES_REQUESTED" (its behaviour is pinned by the new summary test).

In `test/integration/factory.test.ts`:

- import `reviewSchema` and `isCleanVerdict` instead of `isCleanReview`;
- call `defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict)`;
- replace `expect(typeof result.artifacts.review).toBe("string")` with:

```ts
const review = result.artifacts.review as { verdict?: string };
expect(["clean", "changes_requested"]).toContain(review.verdict);
```

This integration test is manual/gated (`FOUNDRY_INTEGRATION`), not run by `mise run test`; the real reviewer must emit the new JSON contract for it to pass.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run test/factory-workflow.test.ts`
Expected: RED. With the old two-parameter `defineFactoryWorkflow`, the third argument is ignored and `reviewSchema` is used as the predicate, so `until` throws a `TypeError`; after the signature is updated but before the gate changes, the structured tests fail on iteration counts. Both prove the new contract is not wired.

- [ ] **Step 3: Wire the workflow**

In `examples/factory-workflow.ts`:

- import `type { ZodType } from "zod"` and type `reviewSchema: ZodType`;
- signature: `(defineWorkflow, reviewSchema: ZodType, isCleanVerdict: (review: unknown) => boolean)`;
- `produces: { name: "review", schema: reviewSchema }`;
- `until: ({ artifacts }) => isCleanVerdict(artifacts.review)`;
- `when: ({ artifacts }) => !isCleanVerdict(artifacts.review)`;
- review prompt: reply with a single JSON object with exactly `verdict` (`clean` or `changes_requested`), `summary`, and `findings` (array of strings); either bare or in one fenced block with nothing before or after it; no other code fences or JSON examples;
- fix prompt: embed `JSON.stringify(artifacts.review, null, 2)`.

In `examples/factory.ts`, import `reviewSchema` and `isCleanVerdict` from `./review.ts` and call `defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict)`.

Remove `isCleanReview` from `examples/review.ts` and delete its two tests in `test/review.test.ts` (the `describe("isCleanReview")` blocks). Also drop `isCleanReview` from that file's import.

- [ ] **Step 4: Update the reviewer agent**

In `agents/reviewer.md`, replace the final-line instruction: reply with a single JSON object with `verdict` (`clean` or `changes_requested`), `summary`, and `findings` (array of strings, empty when clean); bare or one fenced block with nothing before or after it; do not include other code fences or JSON examples.

- [ ] **Step 5: Update the docs**

- `docs/guide/workflows.md`: a schema'd artifact must be raw JSON or exactly one fenced block spanning the whole output; prose around it, raw JSON plus a fence, or multiple fences fail; malformed output fails the step with `ARTIFACT_VALIDATION_FAILED` — schema failures name the failing field, unparseable output reports that it is not valid JSON.
- `docs/guide/agent-library.md`: replace the `STATUS:` gate description with the verdict object; the loop gates on `verdict`; a bad review fails the run; an exhausted loop still completes with `loops.review.converged: false`, so automation should check it.
- `docs/guide/control-flow.md`: replace the sample predicate with `!isCleanVerdict(artifacts.review)` and replace the paragraph below it (which names `isCleanReview` and the final `STATUS:` line) with one sentence: the factory gates on the structured verdict from `examples/review.ts`, and no gate should match substrings of free text.
- `docs/guide/runtime.md`: say `ARTIFACT_VALIDATION_FAILED` also covers invalid/unparseable structured output and names the failing field when schema validation fails.

- [ ] **Step 6: Update the roadmap**

- remove H2 from `Now`; clear `H8`'s and `F1`'s dependency on H2;
- add to `Done`: `- H2: Structured, fail-closed review verdicts (#<PR>).`

- [ ] **Step 7: Run all checks**

Run: `mise run test && mise run typecheck && mise run test-examples && mise run docs-check`
Expected: all pass.

- [ ] **Step 8: Commit**

```bash
git add examples/factory-workflow.ts examples/factory.ts examples/review.ts \
  agents/reviewer.md test/factory-workflow.test.ts test/integration/factory.test.ts \
  test/review.test.ts docs/guide docs/roadmap.md
git commit -m "feat: gate the factory on a structured review verdict"
```

---

## Self-Review

**Spec coverage:** strict extraction + diagnostics → Task 1; verdict schema/predicate → Task 2; factory, integration test, agent, failure semantics, docs and roadmap → Task 3. Compatibility (raw JSON first, schema-less untouched) → Task 1. Quoted-block regression → Task 3 Step 1.

**Placeholder scan:** No TBD/TODO. The PR number in the Done line is inserted after the PR exists, as with H1.

**Type consistency:** `reviewSchema: ZodType` in `defineFactoryWorkflow`; `isCleanVerdict(review: unknown): boolean` at both call sites; the integration test's cast matches `WorkflowResult.artifacts` being `Record<string, unknown>`.

**Review Focus coverage:** quoted block → Task 3 regression test; raw JSON + fence and two fences → Task 1 tests; fence variants/CRLF/whitespace → Task 1 tests; schema-less pass-through → Task 1 test; findings default → Task 2 test; fix-prompt serialization → Task 3 Step 3; malformed review rejects → Task 3 Step 1; clean summary mentioning CHANGES_REQUESTED → Task 3 Step 1; loop exhaustion → Task 3 Step 5 docs.
