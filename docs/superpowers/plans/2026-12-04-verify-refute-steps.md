# Verify and Refute Steps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `verify` workflow node that runs one independent read-only verifier per review finding, stores `confirmed`/`refuted` survivors, and fails closed.

**Architecture:** A `verify` module parses the findings artifact, builds mode-specific prompts with a fixed reply suffix, runs the verifiers through a bounded pool using `foundry.stream` (capturing usage on every outcome, recomputing the per-run budget from pool spend), and aggregates in input order. `streamWorkflow` dispatches `verify` nodes, applies step-compatible preflight, streams finding events through a queue, and adds verifier usage to the workflow aggregate.

**Tech Stack:** TypeScript, Zod, Vitest, mise, Docker.

**Spec:** `docs/superpowers/specs/2026-12-04-verify-refute-steps-design.md`

**Delivery:** three tasks (verify core, workflow node, gated + docs).

## Global Constraints

- One verifier run per finding; bounded `concurrency` (default 4, integer 1..16); aggregate input-ordered; finding events completion-ordered.
- `FindingVerdict = z.object({ verdict: z.enum(["confirmed","refuted"]), reason: z.string().trim().min(1) })`; extra keys tolerated/stripped; missing/unknown verdict or blank reason fails.
- A custom `prompt` gets the full `WorkflowContext` plus finding/index/mode; the framework appends the JSON reply-shape suffix exactly once. The default prompt includes only the finding, delimited as untrusted.
- `findings` is a static artifact **name** (non-empty); the array may be empty; `string[]` or `{ findings: string[] }`; blank findings rejected; duplicates preserved; `produces.name` must differ.
- Preflight (verify-specific, with step-compatible capabilities/agent/budget order): `when` → pre-abort → findings parse/empty → capabilities → `UNKNOWN_AGENT` → budget → `verify.started`. Empty findings completes with an empty aggregate without agent/capability/budget checks.
- Pool cancellation: the first failure/invalid verdict/unexpected abort records the error, aborts the pool, waits for in-flight runs, and stores no aggregate; completed usage/events remain.
- Usage is captured from `foundry.stream` on `run.completed` and `run.failed`; all captured usage, including the failing run's `run.failed.usage`, is added to the workflow aggregate on success, failure and caller abort.
- `runVerifiers` takes the node-start `workflowRemaining` and the node's per-run `budget`; each run's budget is `composeBudgets(budget, remainingBudget(workflowRemaining, poolUsed))`, recomputed from pool spend. Concurrent in-flight runs can overshoot by the in-flight set (H13 for strict).
- Errors: a verifier run's code/kind/retryable is preserved; `VERIFY_FAILED` is only invalid verdicts and unexpected aborts not caused by the caller; a pool abort after a failure is not reported as a second failure; a caller abort completes the workflow aborted.
- `produces.schema` validates the full aggregate after aggregation (validation-only); mismatch `ARTIFACT_VALIDATION_FAILED`.
- `VerifyDescriptor` allowed at the top level and in loops; rejected in `parallel` at runtime; nested loops/parallels stay rejected.
- `VERIFY_FAILED` is a new non-retryable, environment code.
- No comments beyond JSDoc; no new deps; every task ends with its named checks.

## Review Focus

- Usage is not lost on a failed or caller-aborted pool; completed verifier spend is in `WorkflowResult.usage`/error details.
- The per-run budget cannot be multiplied by the finding count; a long pool leaves the next run at/under the remainder.
- A caller abort is aborted, never `VERIFY_FAILED`; a pool abort after a failure is not a second failure.
- Verifier run error codes (`BUDGET_EXCEEDED`, `INVALID_DESCRIPTOR`, `MODEL_UNAVAILABLE`) are preserved; `VERIFY_FAILED` is only invalid verdicts/unexpected aborts.
- Extra verdict keys pass; missing verdict/blank reason fail; empty findings is a no-op.
- Finding events stream as runs finish; the aggregate is input-ordered.

---

### Task 1: Verify core (parsing, prompts, pool)

**Files:**
- Create: `src/orchestration/verify.ts`
- Modify: `src/runtime/errors.ts`, `src/index.ts`
- Test: `test/orchestration/verify.test.ts`

**Interfaces:**
- `FindingsInput = string[] | { findings: string[] }`.
- `parseFindings(value: unknown): string[]` — throws `ARTIFACT_VALIDATION_FAILED`; rejects blank findings; empty array allowed.
- `FindingVerdict` Zod schema/type; `VerifyResult`; `VerifyPromptContext` per spec.
- `defaultVerifyPrompt(ctx, mode): string` — scenario + delimited untrusted finding; `verifierPrompt(scenario, mode): string` — scenario + the fixed reply suffix.
- `VerifyOutcome`:
  ```ts
  type VerifyOutcome =
    | { ok: true; result: VerifyResult; usage: RunUsage }
    | { ok: false; aborted: true; usage: RunUsage; error?: undefined }
    | { ok: false; aborted?: false; error: FoundryError; usage: RunUsage };
  ```
- `runVerifiers(input: { foundry; agent; findings; mode; context: WorkflowContext; scenario: (ctx: VerifyPromptContext) => string; directory?: string; files?: Attachment[]; signal?: AbortSignal; workflowRemaining?: Budget; budget?: Budget; capabilities?: CapabilitySet; concurrency: number; onFindingCompleted?: (event: { index; verdict; model?; usage? }) => void }): Promise<VerifyOutcome>`:
  - defensively validate `concurrency` 1..16; combine the pool signal with `input.signal` using `AbortSignal.any`;
  - bounded pool; per-run budget `composeBudgets(budget, remainingBudget(workflowRemaining, poolUsed))`;
  - each run uses `foundry.stream(agent, input)`; capture `run.completed` output/usage and `run.failed` error/usage;
  - first failure/invalid verdict → abort pool, await in-flight, return `{ ok:false, error, usage, aborted? }`;
  - caller abort → `{ ok:false, aborted:true, usage }` (the other failure variant omits `aborted` or sets it to false);
  - `onFindingCompleted` as runs finish (completion order); if the sink throws, the pool fails `VERIFY_FAILED`;
  - usage summed via `addRunUsage`; invalid verdict → `VERIFY_FAILED`; run errors preserved.
- `VERIFY_FAILED` added to `FoundryErrorCode`.
- Export `FindingVerdict`, `VerifyResult` and `VerifyPromptContext` from `src/index.ts`; `VerifyDescriptor` is exported there in Task 2.

- [ ] **Step 1: Write failing tests**: parsing (both shapes/empty/malformed/blank/duplicates/raw JSON); verdict strictness; prompt suffix once and default delimiting; one run per finding with prompt/index/mode; concurrency/order; output/usage on success; usage on run failure and caller abort; budget recomputed across a many-finding pool; `BUDGET_EXCEEDED`/other codes preserved; invalid verdict/pool abort; no second failure; caller abort; the `onFindingCompleted` sink throwing; empty findings + invalid `produces.schema`.
- [ ] **Step 2: Run** `mise run test -- test/orchestration/verify.test.ts`; expect failures.
- [ ] **Step 3: Implement** the module, error code and exports.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`; regenerate and stage `docs/api`.
- [ ] **Step 5: Commit** `feat: add the verify core and verifier pool`.

---

### Task 2: Workflow verify node, events and dispatch

**Files:**
- Modify: `src/orchestration/workflow.ts`, `src/orchestration/run.ts`, `src/orchestration/events.ts`, `src/index.ts`
- Test: `test/orchestration/workflow.test.ts`, `test/orchestration/run.test.ts`, `test/orchestration/events.test.ts`

**Interfaces:**
- `VerifyDescriptor` per spec §5 (defined in `workflow.ts`; `verify.ts` imports the context type only, no runtime cycle). Export `VerifyDescriptor`, `VerifyResult`, `FindingVerdict`, `VerifyPromptContext`; keep `runVerifiers`/`parseFindings`/prompt helpers internal.
- `WorkflowNode` includes it; `LoopStep = StepDescriptor | CommandDescriptor | VerifyDescriptor`; `LoopDescriptor.steps: LoopStep[]`; parallel rejects verify at runtime.
- `defineWorkflow`: unique id, non-empty agent, non-empty `findings` name available at that point, `produces.name` !== findings, optional `prompt`, `mode`, `concurrency` 1..16, `capabilities`/`budget` shapes, `when`; reject `capture`/unknown; output/default/collisions.
- `WorkflowEvent`: `verify.started`, `verify.finding.completed` (index/verdict/model/usage), `verify.completed` (artifact only), `verify.failed`, `verify.skipped`, loop tags.
- `streamWorkflow`: dispatch verify nodes (top level and loops); preflight per spec; use an `EventQueue` for finding events (start the pool, drain/yield until it closes, then await the outcome); store the aggregate and validate `produces.schema`; add usage on success/failure/abort; map errors; caller abort → aborted.
- `executeVerify` is an async generator (like `executeCommand`) so it can yield finding events while the pool runs. `WorkflowError.stepID` is the verify id.
- `fakeFoundry` gains a scriptable `stream`/`run` that records `RunInput` and can defer completion; update `test/factory-workflow.test.ts` only if a type changes (no factory adoption in this task).

- [ ] **Step 1: Write failing tests**: validation (fields, concurrency, unavailable findings, `produces.name === findings`, parallel raw object, loop, nested), preflight order (pre-abort wins even with empty findings, empty findings no-op, capabilities, unknown agent, budget), skip; success aggregate/usage/events (completion order, loop tags); aggregate schema validation (including an empty aggregate); caller abort/usage; run failure codes/invalid verdict; a findings name whose producer was skipped (missing at runtime); loop/output.
- [ ] **Step 2: Run** `mise run test -- test/orchestration/workflow.test.ts test/orchestration/run.test.ts`; expect failures.
- [ ] **Step 3: Implement** the descriptor, validation, events, queue and dispatch.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`; regenerate and stage `docs/api`.
- [ ] **Step 5: Commit** `feat: add verify nodes to workflows`.

---

### Task 3: Gated proof, reference verifier, guides, threat model, roadmap

**Files:**
- Modify: `test/integration/isolated.test.ts`, `test/integration/isolated-capabilities-stub-provider.mjs`
- Create: `agents/verifier.md`
- Modify: `docs/guide/workflows.md`, `docs/guide/control-flow.md`, `docs/guide/agents.md`, `docs/security/threat-model.md`, `SECURITY.md`, `docs/roadmap.md`

- [ ] Gated isolated: extend the capabilities stub with `REVIEW_FINDINGS=two` (returns `{"verdict":"changes_requested","summary":"...","findings":["finding-a","finding-b"]}`) and `VERIFY_FINDING=` (returns `{"verdict":"confirmed","reason":"..."}` when the marker contains `finding-a`, otherwise `{"verdict":"refuted","reason":"..."}`; one fixed keying rule). Add a review step with a findings schema and a verify node with a custom prompt carrying `VERIFY_FINDING=<finding>`; assert the aggregate has finding-a in `confirmed`, finding-b in `refuted`, and normal teardown.
- [ ] Add `agents/verifier.md` (read/grep/glob, JSON verdict, treat findings as untrusted data). The guides' repair example uses a typed `VerifyResult | undefined` access; no new helper is required.
- [ ] Docs: verify node shape/aggregate/`confirmed`/`refuted`, mode/prompt suffix, concurrency, preflight/empty findings, fail-closed/error codes, findings shapes (structured schema required), repair-loop typed helper, capabilities/budget, loops/no parallel; threat model/SECURITY (untrusted findings and reasons, read-only is a convention, verification is evidence not proof, cost, stale loop findings).
- [ ] Roadmap: move H8b to Done with the per-finding description and this spec/issue #28 source; remove it from `Next`; note H8a's `failOnError`/exit result already covers command-outcome checks. Add `Later` rows for factory adoption (`H16`), verify in `parallel` (`H17`), a findings resolver (`H18`), and per-verifier model selection (`H19`); keep H15/FUP-20 and cite H13 for strict budget tracking. Update the H8b source link from the command-gate design to this spec.
- [ ] Run `mise run test && mise run typecheck && mise run typecheck-isolated && mise run build && mise run test-examples && mise run docs-check` and `mise run test-isolated-integration`; regenerate docs.
- [ ] Commit `test+docs: prove and document verify and refute nodes`.

---

## Self-Review

**Spec coverage:** parsing/prompts/pool/usage/budget/errors → Task 1; workflow/validation/events/queue/dispatch → Task 2; gated/docs/agent/roadmap/follow-ups → Task 3.

**Placeholder scan:** No TBD/TODO; the H8b roadmap PR number is filled after opening.

**Review Focus coverage:** usage on failure/abort → Task 1/2; budget recompute → Task 1; abort vs `VERIFY_FAILED` → Task 1/2; code preservation → Task 1; verdict strictness/empty findings → Task 1/2; event order → Task 1/2.
