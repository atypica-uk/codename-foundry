# Verify and Refute Steps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `verify` workflow node that runs one independent read-only verifier per review finding, stores `confirmed`/`refuted` survivors, and fails closed.

**Architecture:** A `verify` module parses the findings artifact, builds mode-specific prompts with a fixed reply suffix, runs the verifiers through a bounded pool with cancellation, and aggregates in input order. `streamWorkflow` dispatches `verify` nodes, applies step-compatible preflight, emits `verify.*` events, and adds the verifier usage to the workflow aggregate.

**Tech Stack:** TypeScript, Zod, Vitest, mise, Docker.

**Spec:** `docs/superpowers/specs/2026-12-04-verify-refute-steps-design.md`

**Delivery:** three tasks (verify core, workflow node, gated + docs).

## Global Constraints

- One verifier run per finding; bounded `concurrency` (default 4, integer 1..16); aggregate input-ordered.
- `FindingVerdict = z.object({ verdict: z.enum(["confirmed","refuted"]), reason: z.string().min(1) })`; extra keys tolerated/stripped; missing/unknown verdict or empty reason fails.
- A custom `prompt` supplies the scenario; the framework always appends the JSON reply-shape instruction. The default prompt is mode-specific.
- `findings` is a static artifact name accepting `string[]` or `{ findings: string[] }`; malformed/missing → `ARTIFACT_VALIDATION_FAILED`; unavailable at definition → `INVALID_DESCRIPTOR`.
- Preflight order matches agent steps: `when` → capabilities → `UNKNOWN_AGENT` → findings → budget. A skipped step wins.
- Pool cancellation: the first verifier failure/invalid verdict records the error, aborts the pool, waits for in-flight runs, and stores no aggregate; completed usage is still added. A caller abort completes the workflow aborted with no `verify.failed`.
- Error mapping: a verifier run's `BUDGET_EXCEEDED` is preserved; other failures/unparseable verdicts are `VERIFY_FAILED`; caller abort is aborted.
- Usage: every verifier run's usage is added to the workflow aggregate; budget/capabilities compose narrow-only with the workflow.
- `VerifyDescriptor` is allowed at the top level and in loops; rejected in `parallel`; nested loops/parallels stay rejected.
- `produces.schema` is validation-only; the aggregate is always the full `VerifyResult`.
- `VERIFY_FAILED` is a new non-retryable, environment code.
- No comments beyond JSDoc; no new deps; every task ends with its named checks.

## Review Focus

- A caller abort is aborted, never `VERIFY_FAILED`; a pool abort after a failure is not reported as a second failure.
- A verifier run's `BUDGET_EXCEEDED` is `BUDGET_EXCEEDED`, not `VERIFY_FAILED`.
- The first failure cancels in-flight runs; no new runs start; completed usage/events remain.
- Extra verdict keys are tolerated, but a missing verdict/empty reason fails.
- The aggregate is input-ordered while `verify.finding.completed` is completion-ordered.
- Preflight order (capabilities/unknown agent/findings/budget) matches steps.

---

### Task 1: Verify core (parsing, prompts, pool)

**Files:**
- Create: `src/orchestration/verify.ts`
- Modify: `src/runtime/errors.ts`, `src/index.ts`
- Test: `test/orchestration/verify.test.ts`

**Interfaces:**
- `FindingsInput = string[] | { findings: string[] }`.
- `parseFindings(value: unknown): string[]` — throws `FoundryError` `ARTIFACT_VALIDATION_FAILED`; empty arrays allowed.
- `FindingVerdict` Zod schema and type; `VerifyResult` per spec §5.
- `VerifyPromptContext` per spec §5.
- `defaultVerifyPrompt(ctx, mode): string` — scenario only; `verifierPrompt(ctx, mode): string` — scenario + the fixed JSON reply suffix.
- `runVerifiers(input: { foundry: Foundry; agent: string; findings: string[]; mode; prompt: (ctx) => string; directory?: string; files?: Attachment[]; signal?: AbortSignal; budget?: Budget; capabilities?: CapabilitySet; concurrency: number; onFindingCompleted?: (event) => void }): Promise<{ result: VerifyResult; usage: RunUsage }>`:
  - bounded pool, input-indexed results;
  - each run `foundry.run(agent, { prompt: verifierPrompt(...), directory, files, signal: combined, budget, capabilities })`;
  - first failure/invalid verdict → record, abort pool, await in-flight, throw the mapped error;
  - `onFindingCompleted` called as each run finishes (completion order) with `{ index, verdict, model?, usage? }`;
  - usage summed via `addRunUsage`;
  - caller abort → throw `AbortError` after in-flight settle;
  - run `BUDGET_EXCEEDED` preserved; other failures `VERIFY_FAILED` (details include index).
- `VERIFY_FAILED` added to `FoundryErrorCode`.
- Export the public types/functions needed by the node.

- [ ] **Step 1: Write failing tests**: parse `string[]`/`{findings}`/empty/malformed; verdict strictness (extra keys pass, missing/empty fail); prompt suffix on custom/default; one run per finding with the right prompt/index/mode; concurrency limit/order; input-ordered aggregate vs completion-ordered callbacks; usage sum; run failure → `VERIFY_FAILED`; `BUDGET_EXCEEDED` preserved; invalid verdict; caller abort; pool abort stops new runs and keeps completed usage.
- [ ] **Step 2: Run** `mise run test -- test/orchestration/verify.test.ts`; expect failures.
- [ ] **Step 3: Implement** the module, error code and exports.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`; regenerate and stage `docs/api`.
- [ ] **Step 5: Commit** `feat: add the verify core and verifier pool`.

---

### Task 2: Workflow verify node, events and dispatch

**Files:**
- Modify: `src/orchestration/workflow.ts`, `src/orchestration/run.ts`, `src/orchestration/events.ts`, `src/index.ts`
- Test: `test/orchestration/workflow.test.ts`, `test/orchestration/run.test.ts`, `test/orchestration/events.test.ts`, `test/factory-workflow.test.ts`

**Interfaces:**
- `VerifyDescriptor` per spec §5; `WorkflowNode` includes it; `LoopStep = StepDescriptor | CommandDescriptor | VerifyDescriptor`; `LoopDescriptor.steps: LoopStep[]`; parallel rejects verify.
- `defineWorkflow`: unique id, non-empty agent, `findings` non-empty and available at that point, `produces.name`, optional `prompt` function, `mode`, `concurrency` 1..16, `capabilities`/`budget` shapes, `when`; reject `capture`/unknown fields; output/default/collisions.
- `WorkflowEvent` adds `verify.started`, `verify.finding.completed` (index/verdict/model/usage), `verify.completed` (artifact/confirmed/refuted), `verify.failed`, `verify.skipped`, loop tags.
- `streamWorkflow`: dispatch verify nodes (top level and loops) with the preflight order; resolve capabilities/unknown agent/findings/budget; call `runVerifiers`; store the aggregate; sum usage; emit events; map errors; caller abort → aborted; `when` skip.
- `workflow.output`/default output handles a trailing verify node.
- `fakeFoundry` gets a scriptable `run` for verifier prompts (if not already sufficient).
- `VERIFY_FAILED` mapping in `WorkflowError` with `stepID` = verify id.

- [ ] **Step 1: Write failing tests**: validation (fields, concurrency, unavailable findings, parallel, loop, nested), preflight precedence (`when`/capabilities/unknown agent/findings/budget), skip; success aggregate/usage/events/order/tags; caller abort; run failure/invalid verdict; budget preserved; loop and output.
- [ ] **Step 2: Run** `mise run test -- test/orchestration/workflow.test.ts test/orchestration/run.test.ts`; expect failures.
- [ ] **Step 3: Implement** the descriptor, validation, events and dispatch.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`; regenerate and stage `docs/api`.
- [ ] **Step 5: Commit** `feat: add verify nodes to workflows`.

---

### Task 3: Gated proof, reference verifier, guides, threat model, roadmap

**Files:**
- Modify: `test/integration/isolated.test.ts`, `test/integration/isolated-capabilities-stub-provider.mjs` if needed
- Create: `agents/verifier.md`
- Modify: `docs/guide/workflows.md`, `docs/guide/control-flow.md`, `docs/guide/agents.md`, `docs/security/threat-model.md`, `SECURITY.md` if needed, `docs/roadmap.md`

- [ ] Gated isolated: a stub reviewer produces two findings; a stub verifier returns one `confirmed` and one `refuted`; the aggregate is exposed with the survivors; normal teardown. Extend the stub with `VERIFY_FINDING=` handling if needed.
- [ ] Add `agents/verifier.md` (read-only, JSON verdict instructions).
- [ ] Docs: verify node shape/aggregate/`confirmed`/`refuted`, `mode`/prompt suffix, concurrency, fail-closed/error codes, findings shapes, repair-loop usage, capabilities/budget, loops, no parallel; threat model/SECURITY (untrusted findings, read-only verifier, verification is evidence not proof, cost).
- [ ] Roadmap: H8b Done with PRs; correct the H8b row to per-finding review verification; keep H15/FUP-20; update release-gate notes.
- [ ] Run `mise run test && mise run typecheck && mise run typecheck-isolated && mise run build && mise run test-examples && mise run docs-check` and `mise run test-isolated-integration`; regenerate docs.
- [ ] Commit `test+docs: prove and document verify and refute nodes`.

---

## Self-Review

**Spec coverage:** parsing/prompts/pool/errors → Task 1; workflow/validation/events/dispatch → Task 2; gated/docs/agent/roadmap → Task 3.

**Placeholder scan:** No TBD/TODO; the H8b roadmap PR number is filled after opening.

**Review Focus coverage:** abort vs `VERIFY_FAILED` → Task 1/2; budget preserved → Task 1; pool cancellation/usage → Task 1; strict-but-tolerant verdicts → Task 1; aggregate/event order → Task 1/2; preflight precedence → Task 2.
