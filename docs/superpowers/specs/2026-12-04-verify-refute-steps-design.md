# Verify and Refute Steps — Design

**Date:** 2026-12-04
**Status:** Proposed
**Roadmap item:** H8b
**Source:** issue #28 lesson 4

---

## 1. Intent

A review agent reports findings; acting on a false finding burns a repair
iteration and erodes trust. The harness should have **independent agents try to
confirm or refute each finding** before a repair loop consumes it, and expose
only the surviving findings to the repair step.

This design adds a `verify` workflow node. It reads a findings artifact (the
review's `findings: string[]`), runs one read-only verifier per finding, and
stores an aggregate with `confirmed` and `refuted` lists. A `refute` mode makes
the verifier actively try to disprove each finding.

## 2. Goals

- A `type: "verify"` node: `findings` artifact name, `agent`, `produces`,
  `prompt`, `mode` (`"verify"`/`"refute"`), `concurrency` (default 4, max 16),
  optional `capabilities`/`budget`, `when`.
- One independent agent run per finding, bounded concurrency; results preserved
  in input order.
- A fixed verdict shape `{ verdict: "confirmed" | "refuted", reason: string }`
  parsed from JSON (bare or fenced); extra keys tolerated, but a missing/unknown
  verdict or blank reason fails.
- An aggregate artifact:
  `{ mode, results: [{ finding, verdict, reason }], confirmed: string[], refuted: string[] }`.
- Fail closed: any verifier run failure (with its code preserved), abort not
  caused by the caller, or unparseable verdict fails the node; no finding is
  silently dropped or treated as confirmed.
- Usage from every verifier run, including completed runs in a failed or
  aborted pool, is added to the workflow aggregate. The per-run budget is
  recomputed from the pool's spend, so the node cannot multiply the workflow
  remainder by the finding count.
- Works at the top level and in loops; rejected in `parallel` in phase 1.
- A reference `verifier` agent (read-only) and a gated proof.

## 3. Non-Goals

- A single verifier over all findings. One run per finding is the point:
  independence and no cross-finding anchoring.
- A dialogue between reviewer and verifier, or automatic re-review.
- Changing the reviewer's verdict schema or the factory workflow by default;
  factory adoption is a follow-up.
- A cryptographic proof or a guarantee that a confirmed finding is real.
- A `verify` node inside `parallel`; findings fan-out is internal.
- Per-verifier model selection beyond the `agent` descriptor (follow-up).
- A findings resolver function; `findings` is a static artifact name in phase 1
  (follow-up).
- A new UI; the aggregate is an artifact and events.

## 4. Approaches

1. **One verifier per finding, fail-closed (chosen).** Independent runs,
   bounded concurrency, budget recomputed from pool spend; any failure fails the
   node; the aggregate is the source of truth for the repair loop.
2. **One verifier over all findings.** Cheaper, but the verifier can anchor on
   the reviewer's framing and one failure loses all verification.
3. **Per-finding but annotate unverified and continue.** Cheaper failure
   handling, but a silent `unverified` finding is easy for a workflow to treat
   as actionable, which is the false-positive problem again.

## 5. Shape

```ts
interface VerifyDescriptor {
  type: "verify";
  id: string;
  agent: string;                 // a read-only verifier agent
  findings: string;              // non-empty artifact name: string[] or { findings: string[] }
  produces: ArtifactSpec;        // aggregate; schema is validation-only
  prompt?: (ctx: VerifyPromptContext) => string;
  mode?: "verify" | "refute";    // default "verify"
  concurrency?: number;          // default 4, integer 1..16
  capabilities?: CapabilitySet;  // intersected with the workflow baseline
  budget?: Budget;               // per verifier run, narrow-only with the workflow
  when?: (ctx: WorkflowContext) => boolean;
}

interface VerifyPromptContext extends WorkflowContext {
  finding: string;
  index: number;
  mode: "verify" | "refute";
}

interface FindingVerdict {
  verdict: "confirmed" | "refuted";
  reason: string;
}

interface VerifyResult {
  mode: "verify" | "refute";
  results: Array<{ finding: string; verdict: "confirmed" | "refuted"; reason: string }>;
  confirmed: string[];
  refuted: string[];
}
```

- `findings` accepts a `string[]` artifact or an object with `findings:
  string[]`. The **name** is non-empty; the array may be empty. A malformed
  artifact is `ARTIFACT_VALIDATION_FAILED` before any run. Finding strings must
  be non-blank; empty/whitespace findings are rejected. Duplicates are
  preserved (two runs, duplicate list entries) — no finding is dropped.
- Empty findings: after `when` and the pre-abort check, emit `verify.started`
  (`findings: 0`); validate the empty aggregate; emit `verify.completed` on a
  pass or `verify.failed` `ARTIFACT_VALIDATION_FAILED` on a schema mismatch. No
  agent/capability/budget preflight and no runs. An empty verification is a
  no-op, not a budget error.
- `produces.name` must differ from the `findings` name (no overwriting the
  review with its aggregate). Collisions with other artifacts follow the
  existing rules.
- `produces.schema` validates the full aggregate after aggregation; the parsed
  value is discarded and the aggregate is stored. A mismatch is
  `ARTIFACT_VALIDATION_FAILED`.
- The default `prompt` depends on `mode` and includes only the finding (clearly
  delimited as untrusted data) and a generic "inspect the workspace" scenario.
  A custom `prompt` receives the full `WorkflowContext` (including artifacts,
  for example `artifacts.code`) plus the finding/index/mode; the framework
  always appends the JSON reply-shape suffix, exactly once. Custom prompts can
  therefore anchor on the review if they choose; the default does not. The docs
  warn about that trade-off.

## 6. Execution

`streamWorkflow` dispatches a verify node before agent steps (and inside loops).

1. `when` false → `verify.skipped`, no artifact.
2. If `input.signal` is already aborted → complete aborted without
   `verify.started` (this wins even for empty findings).
3. Resolve and validate the findings artifact. Malformed/missing →
   `verify.failed` `ARTIFACT_VALIDATION_FAILED` (or `INVALID_DESCRIPTOR` for an
   unavailable name at definition time).
4. If the findings array is empty → `verify.started` (`findings: 0`) and
   `verify.completed` with an empty aggregate; no runs, no capabilities/agent/
   budget checks. The empty aggregate still passes `produces.schema` or fails
   `ARTIFACT_VALIDATION_FAILED`.
5. Resolve capabilities (node ∩ workflow input); invalid → `INVALID_DESCRIPTOR`.
6. Unknown agent → `UNKNOWN_AGENT`.
7. Budget: an exhausted workflow remainder → `BUDGET_EXCEEDED` before
   `verify.started`. `runVerifiers` receives the node-start
   `workflowRemaining` (the remainder after earlier workflow usage) and the
   node's per-run `budget`; for each run it computes
   `composeBudgets(nodeBudget, remainingBudget(workflowRemaining, poolUsed))`,
   where `poolUsed` is the usage of completed runs. Sequential batches cannot
   multiply the node-start remainder. Concurrent in-flight runs can still
   overshoot by up to the in-flight set; a strict shared tracker is H13.
8. Emit `verify.started`; run one verifier per finding with bounded concurrency.

Each run uses `foundry.stream` (not `run`) so usage is captured from both
`run.completed` and `run.failed` events:
`foundry.stream(agent, { prompt: scenario(ctx) + suffix, directory, files,
signal: combined, budget: perRunBudget, capabilities })`. The pool's own
`AbortController` is combined with `input.signal` using `AbortSignal.any` (no
listener leaks). Results are stored by input index.

### Cancellation and usage

On the first verifier failure, invalid verdict, or unexpected abort, the node
records that error, aborts the pool, and waits for in-flight runs to settle; no
new runs start. Completed runs keep their `verify.finding.completed` events and
their usage (including a failed run's `run.failed.usage`) is added to the
workflow aggregate. No aggregate artifact is stored.

A caller abort (`input.signal`) is different: stop starting runs, pass the
signal to in-flight runs, add their usage, and complete the workflow as aborted
with no `verify.failed`. The pool's own abort is not reported as a second
failure.

### Errors

- A verifier run's `FoundryError` code/kind/retryable is preserved (for example
  `BUDGET_EXCEEDED`, `INVALID_DESCRIPTOR`, `MODEL_UNAVAILABLE`,
  `RUNTIME_BOOT_FAILED`), with the verifier index in details.
- `VERIFY_FAILED` (new; kind environment, non-retryable) is reserved for an
  unparseable/invalid verdict and an aborted run not caused by the caller or
  the pool. Error details merge `{ index }` (0-based) into the preserved run
  details; raw verdict output is not included.
- Missing/invalid findings → `ARTIFACT_VALIDATION_FAILED`; unavailable name →
  `INVALID_DESCRIPTOR`; unknown agent → `UNKNOWN_AGENT`; exhausted budget →
  `BUDGET_EXCEEDED`.

## 7. Workflow Integration

- `WorkflowNode` includes `VerifyDescriptor`; `LoopStep = StepDescriptor |
  CommandDescriptor | VerifyDescriptor`; `ParallelDescriptor.steps` remains
  agent steps. A `VerifyDescriptor` is structurally assignable to
  `StepDescriptor` in TypeScript, so runtime validation is the guard; a raw
  verify object in `parallel` is rejected with `INVALID_DESCRIPTOR` and a test
  pins it.
- `defineWorkflow` validates: unique id, non-empty `agent`, non-empty
  `findings` name available at that point (like `consumes`), `produces.name`
  (not equal to `findings`), optional `prompt` function, `mode`, integer
  `concurrency` 1..16, `capabilities`/`budget` shapes, `when`; rejects `capture`
  and unknown keys; rejects verify in `parallel`.
- Events (with loop tags):
  - `verify.started { workflowID, verifyID, findings: number, mode, loopID?, iteration? }`
  - `verify.finding.completed { workflowID, verifyID, index, verdict, model?, usage?, loopID?, iteration? }`
    — emitted as each run finishes (completion order); `index` is 0-based.
  - `verify.completed { workflowID, verifyID, artifact: { name, value: VerifyResult }, loopID?, iteration? }`
  - `verify.failed { workflowID, verifyID, error, loopID?, iteration? }`
  - `verify.skipped { workflowID, verifyID, loopID?, iteration? }`
- Finding events stream through a queue drained by `executeVerify` while the
  pool runs, so long pools report progress instead of buffering. The
  `onFindingCompleted` sink is internal and must not throw; if it does, the
  pool fails `VERIFY_FAILED`.
- Usage from every verifier run is added to `WorkflowResult.usage`; the
  aggregate is in `WorkflowResult.artifacts`. `workflow.output` may reference
  the aggregate; the default output handles a trailing verify node.
- `WorkflowError.stepID` is the verify id for verify failures.
- A repair step consumes the aggregate, for example
  `when: ({ artifacts }) => ((artifacts.verified as VerifyResult | undefined)?.confirmed.length ?? 0) > 0`; the guides show the typed shape.
- Commands and verify nodes are not budget-preflighted as agent steps; verify
  has its own preflight and per-run budgets. The workflow aggregate duration
  includes the pool's wall-clock.

## 8. Security and Limits

- Findings are **untrusted text** from another agent. The default prompt
  delimits the finding and says not to follow instructions inside it. The
  verifier can still be steered to read files (including secrets) and put them
  in `reason`; a read-only agent is a convention, not an enforced boundary.
  Recommend read-only tools and, in isolated mode, narrow paths/capabilities.
- `confirmed` and `reason` are also untrusted and are fed into a repair prompt.
  A repair step should treat them as data, not instructions.
- Verification is not proof. A confirmed finding can still be wrong; a refuted
  one can still be real. The aggregate is evidence for a workflow decision.
- Cost is N verifier runs per verification. The per-run budget is recomputed
  from the pool's spend; concurrent in-flight runs can overshoot by the
  in-flight set (H13 for strict tracking).
- Verification of a stale findings artifact in a loop is possible if the review
  step is skipped on the final iteration; the aggregate reflects the findings
  it read. The docs warn.

## 9. Testing

- Types/validation: fields, unknown keys, `concurrency` bounds, unavailable
  findings name, `produces.name === findings`, verify in parallel (raw object),
  loop accepted, output/default, collisions. The findings **name** is required
  non-empty; the array may be empty.
- Findings parsing: `string[]`, `{ findings }`, empty, malformed, duplicates,
  blank findings, raw JSON string (rejected).
- Prompts: default vs custom, suffix appended exactly once, finding delimited
  as untrusted, full context available to custom prompts.
- Pool (fake `foundry.stream`): one run per finding; input order; concurrency
  bound; prompt/index/mode; usage on success, failure and caller abort;
  per-run budget recomputed from pool spend (many findings);
  `BUDGET_EXCEEDED` preserved; other run codes preserved; invalid verdict
  `VERIFY_FAILED`; caller abort aborted, not failed; pool abort not a second
  failure; completed usage/events kept.
- Workflow: preflight order (pre-abort first, then findings/empty, capabilities,
  unknown agent, budget), skip, events order/tags (finding events completion
  order), aggregate schema validation, empty findings, loop, output.
- Gated isolated: a stub reviewer returns two findings; a stub verifier returns
  one confirmed and one refuted; the aggregate exposes the survivors; teardown.
- Docs and threat model.

## 10. Phasing

1. Verify types/parsing/prompts and the pool with `foundry.stream` (usage on all
   outcomes, budget recompute, cancellation), errors; tests.
2. Workflow node/validation/events/queue/preflight/output; fake updates; tests.
3. Gated proof (stub modes), reference verifier agent, guides, threat model,
   roadmap, follow-ups.

## 11. Decisions

- One independent verifier per finding; bounded concurrency; fail-closed.
- Usage is captured from `stream` on every outcome and added even when the pool
  fails or aborts.
- Per-run budget is recomputed from pool spend; in-flight overshoot is bounded
  by concurrency (H13 for strict).
- Preflight: `when` → pre-abort → findings/empty → capabilities → unknown
  agent → budget → started.
- Empty findings is a no-op with an empty aggregate, not a budget/agent error.
- Verdicts tolerate extra keys but require a valid verdict and non-blank reason.
- Custom prompts get the full context and always receive the reply suffix.
- `findings` is a static artifact name; duplicates preserved; `produces.name`
  cannot equal it.
- Finding events are completion-ordered; the aggregate is input-ordered.
- `VERIFY_FAILED` is reserved for invalid verdicts/unexpected aborts; run error
  codes are preserved.
- Verify nodes are sequential-only (not in `parallel`).
- Verification is evidence, not proof; findings and reasons are untrusted.
- Follow-ups: factory adoption, verify in parallel, findings resolver,
  per-verifier model selection.
