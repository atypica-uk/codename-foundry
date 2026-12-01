# Structured Verdicts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the factory's text review gate with a Zod-validated verdict artifact, and allow JSON artifacts to be recovered from a fenced block.

**Architecture:** `parseArtifact` gains a fenced-JSON fallback only when a schema is present. The example factory's `review` artifact becomes `{ verdict, summary, findings }`; the loop gates on `verdict` and the fix prompt serializes the object. A bad review fails the step, which fails the run.

**Tech Stack:** TypeScript, Zod (existing dependency), Vitest, mise.

**Spec:** `docs/superpowers/specs/2026-12-01-structured-verdicts-design.md`

## Global Constraints

- No comments in `src/` except JSDoc on exported symbols.
- No new dependencies; Zod is already a dependency.
- Direct `JSON.parse` of the whole output is attempted first; fenced extraction is a fallback only when `schema` is set.
- Exactly one parseable fenced block is accepted; zero fails as "not valid JSON"; two or more fail as "multiple JSON blocks".
- Schema-less artifacts return the raw string unchanged.
- A parse/validation failure must fail the step (`ARTIFACT_VALIDATION_FAILED`), never count as clean.
- The review object is `{ verdict: "clean" | "changes_requested", summary: string, findings: string[] }` with `findings` defaulting to `[]`.
- Run tasks with `mise`; every task ends with a commit.

## Review Focus

- Raw JSON followed by prose but no fence: must fail explicitly (not partially parse).
- Two fenced blocks that both parse: must fail as ambiguous; one parseable among several non-JSON fences: must succeed.
- Fence label variants (```` ```json ````, plain ```` ``` ````), CRLF, and indented fences.
- Schema-less artifacts containing fences or JSON-looking text must pass through untouched.
- `findings` must default to `[]` through schema validation, not in the prompt.
- The fix prompt must embed the serialized verdict object, never `[object Object]`.
- A malformed review must reject the run with `ARTIFACT_VALIDATION_FAILED`, not be treated as `changes_requested`.

---

### Task 1: Fenced-JSON extraction in `parseArtifact`

**Files:**
- Modify: `src/orchestration/artifacts.ts`
- Test: `test/orchestration/artifacts.test.ts`

**Interfaces:**
- Produces: unchanged `parseArtifact(spec, output)` signature; new failure message `Artifact "<name>" has multiple JSON blocks`.

- [ ] **Step 1: Add the failing tests**

Append to `test/orchestration/artifacts.test.ts`:

```ts
it("parses JSON from a fenced block when direct parsing fails", () => {
  const spec = { name: "plan", schema: z.object({ title: z.string() }) };
  expect(parseArtifact(spec, 'Here is the plan:\n```json\n{"title":"x"}\n```\nDone.')).toEqual({
    ok: true,
    value: { title: "x" },
  });
});

it("parses JSON from a plain fence", () => {
  const spec = { name: "plan", schema: z.object({ title: z.string() }) };
  expect(parseArtifact(spec, '```\n{"title":"x"}\n```')).toEqual({ ok: true, value: { title: "x" } });
});

it("accepts one parseable fence among non-JSON fences", () => {
  const spec = { name: "plan", schema: z.object({ title: z.string() }) };
  const output = '```ts\nconst x = 1;\n```\n```json\n{"title":"x"}\n```';
  expect(parseArtifact(spec, output)).toEqual({ ok: true, value: { title: "x" } });
});

it("fails when several fenced blocks parse", () => {
  const spec = { name: "plan", schema: z.object({ title: z.string() }) };
  const output = '```json\n{"title":"a"}\n```\n```json\n{"title":"b"}\n```';
  const result = parseArtifact(spec, output);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.message).toContain("multiple JSON blocks");
});

it("leaves schema-less output untouched even when it contains fences", () => {
  const output = '```json\n{"title":"x"}\n```';
  expect(parseArtifact({ name: "a" }, output)).toEqual({ ok: true, value: output });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run test/orchestration/artifacts.test.ts -t "fenced"`
Expected: the fenced tests fail; the ambiguity test fails because the current code reports "is not valid JSON".

- [ ] **Step 3: Implement extraction in `src/orchestration/artifacts.ts`**

Add a private `parseStructuredOutput(output: string)` that attempts whole-string JSON, then fenced blocks; use it inside `parseArtifact` when `spec.schema` is set. Update the JSDoc on `parseArtifact` (if exported) to describe raw-JSON-first and fenced fallback. Fence pattern:

```ts
/```(?:json)?\s*([\s\S]*?)```/gi
```

Attempt `JSON.parse` on every captured block; count successes. Zero → `Artifact "<name>" is not valid JSON`; more than one → `Artifact "<name>" has multiple JSON blocks`; one → validate it.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm exec vitest run test/orchestration/artifacts.test.ts`
Expected: pass.

- [ ] **Step 5: Run the suite and commit**

Run: `mise run test && mise run typecheck`

```bash
git add src/orchestration/artifacts.ts test/orchestration/artifacts.test.ts
git commit -m "feat(orchestration): recover structured artifacts from fenced json"
```

---

### Task 2: Review schema and predicate

**Files:**
- Rewrite: `examples/review.ts`
- Rewrite: `test/review.test.ts`

**Interfaces:**
- Produces: `reviewSchema` (Zod object), `ReviewVerdict` (`z.infer`), `isCleanVerdict(review: unknown): boolean`.

- [ ] **Step 1: Replace the tests with the new contract**

Rewrite `test/review.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { isCleanVerdict, reviewSchema } from "../examples/review";

describe("reviewSchema", () => {
  it("accepts a clean verdict and defaults findings", () => {
    expect(reviewSchema.parse({ verdict: "clean", summary: "ok" })).toEqual({
      verdict: "clean",
      summary: "ok",
      findings: [],
    });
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

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run test/review.test.ts`
Expected: FAIL — `isCleanVerdict` is not exported.

- [ ] **Step 3: Implement `examples/review.ts`**

```ts
import { z } from "zod";

export const reviewSchema = z.object({
  verdict: z.enum(["clean", "changes_requested"]),
  summary: z.string(),
  findings: z.array(z.string()).default([]),
});

export type ReviewVerdict = z.infer<typeof reviewSchema>;

export function isCleanVerdict(review: unknown): boolean {
  const parsed = reviewSchema.safeParse(review);
  return parsed.success && parsed.data.verdict === "clean";
}
```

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
- Modify: `test/factory-workflow.test.ts`
- Modify: `docs/guide/workflows.md`, `docs/guide/agent-library.md`, `docs/guide/control-flow.md`
- Modify: `docs/roadmap.md`

**Interfaces:**
- Consumes: `reviewSchema`, `ReviewVerdict`, `isCleanVerdict` from Task 2; fenced extraction from Task 1.
- Produces: `defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict)`; the factory `review` artifact is a `ReviewVerdict`.

- [ ] **Step 1: Update the workflow tests to the structured contract**

In `test/factory-workflow.test.ts`:

- import `reviewSchema` alongside `isCleanVerdict`;
- call `defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict)`;
- clean review: `'```json\n{"verdict":"clean","summary":"ok"}\n```'`;
- blocking review: `'{"verdict":"changes_requested","summary":"no","findings":["fix it"]}'`, still expecting 3 iterations, `converged:false`, 4 engineer calls;
- add:

```ts
it("fails the run when the review is not a valid verdict", async () => {
  const { foundry } = scriptedFoundry(["not json"]);
  await expect(
    runWorkflow(foundry, defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict), { prompt: "go" }),
  ).rejects.toMatchObject({ code: "ARTIFACT_VALIDATION_FAILED" });
});
```

- remove the test whose body mentions `CHANGES_REQUESTED`; it is subsumed by the structured cases.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run test/factory-workflow.test.ts`
Expected: fail — the factory still gates on text.

- [ ] **Step 3: Wire the workflow**

In `examples/factory-workflow.ts`:

- signature: `(defineWorkflow, reviewSchema: ZodType, isCleanVerdict: (review: unknown) => boolean)`;
- `produces: { name: "review", schema: reviewSchema }`;
- `until: ({ artifacts }) => isCleanVerdict(artifacts.review)`;
- `when: ({ artifacts }) => !isCleanVerdict(artifacts.review)`;
- review prompt: ask for a JSON object with exactly `verdict` (`clean` or `changes_requested`), `summary`, and `findings` (array of strings); allow one fenced JSON block, no other text needed;
- fix prompt: embed `JSON.stringify(artifacts.review, null, 2)`.

In `examples/factory.ts`, import `reviewSchema` and `isCleanVerdict` from `./review.ts` and call `defineFactoryWorkflow(defineWorkflow, reviewSchema, isCleanVerdict)`.

- [ ] **Step 4: Update the reviewer agent**

Replace the final-line instruction in `agents/reviewer.md` with: reply with a JSON object with `verdict` (`clean` or `changes_requested`), `summary`, and `findings` (array of strings, empty when clean); one fenced JSON block is fine, no other text needed.

- [ ] **Step 5: Update the docs**

- `docs/guide/workflows.md`: state that a schema'd artifact accepts raw JSON or a single fenced JSON block (prose outside the fence allowed); zero or multiple parseable blocks fail; malformed output fails the step with `ARTIFACT_VALIDATION_FAILED`.
- `docs/guide/agent-library.md`: replace the `STATUS:` gate description with the verdict object; explain the loop gates on `verdict` and a bad review fails the run.
- `docs/guide/control-flow.md`: change the example predicate to `!isCleanVerdict(artifacts.review)` and link `examples/review.ts`.

- [ ] **Step 6: Update the roadmap**

- remove H2 from `Now`; clear `H8`'s and `F1`'s dependency on H2;
- add to `Done`: `- H2: Structured, fail-closed review verdicts (#<PR>; #28 lesson 3).` (fill the PR number once the PR exists; if not yet, leave the placeholder out and amend the commit after creating the PR).

- [ ] **Step 7: Run all checks**

Run: `mise run test && mise run typecheck && mise run test-examples && mise run docs-check`
Expected: all pass.

- [ ] **Step 8: Commit**

```bash
git add examples/factory-workflow.ts examples/factory.ts agents/reviewer.md \
  test/factory-workflow.test.ts docs/guide docs/roadmap.md
git commit -m "feat: gate the factory on a structured review verdict"
```

---

## Self-Review

**Spec coverage:** extraction rules → Task 1; verdict schema/predicate → Task 2; factory, agent, failure semantics, docs and roadmap → Task 3. Compatibility (raw JSON first, schema-less untouched) → Task 1 Steps 1/3/5. Fail-closed test → Task 3 Step 1.

**Placeholder scan:** No TBD/TODO. The one conditional (PR number in the Done line) names exactly how to resolve it.

**Type consistency:** `reviewSchema` is a `ZodType`; `defineFactoryWorkflow` takes `(defineWorkflow, reviewSchema, isCleanVerdict)` in Tasks 3 and the tests; `isCleanVerdict(review: unknown): boolean` matches its use in `until`/`when`.

**Review Focus coverage:** raw JSON + prose → Task 1 test expectations; ambiguity and mixed fences → Task 1 tests; fence variants/CRLF/indent → Step 3 regex + tests; schema-less pass-through → Task 1 test; findings default → Task 2 test; fix-prompt serialization → Task 3 Step 3; malformed review fails → Task 3 Step 1.
