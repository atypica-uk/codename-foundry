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
the verifier actively try to disprove each finding. It builds on the structured
verdicts (H2), the workflow/loop model, and the budget/usage work (H10).

## 2. Goals

- A `type: "verify"` node: `findings` artifact name, `agent`, `produces`,
  `prompt`, `mode` (`"verify"`/`"refute"`), `concurrency` (default 4, max 16),
  optional `capabilities`/`budget`, `when`.
- One independent agent run per finding, bounded concurrency; results preserved
  in input order.
- A fixed verdict shape `{ verdict: "confirmed" | "refuted", reason: string }`
  parsed from JSON (bare or fenced).
- An aggregate artifact:
  `{ mode, results: [{ finding, verdict, reason }], confirmed: string[], refuted: string[] }`.
- Fail closed: any verifier run failure, abort, or unparseable verdict fails
  the node (`VERIFY_FAILED`); no finding is silently dropped or treated as
  confirmed.
- Usage from every verifier run is added to the workflow aggregate; the node
  obeys the workflow budget and capabilities (narrow-only).
- Works at the top level and in loops; rejected in `parallel` in phase 1.
- A reference `verifier` agent (read-only) and a gated proof.

## 3. Non-Goals

- A single verifier over all findings. One run per finding is the point:
  independence and no cross-finding anchoring. (A future `concurrency: 1` is
  still per-finding, just serial.)
- A dialogue between reviewer and verifier, or automatic re-review.
- Changing the reviewer's verdict schema or the factory workflow by default;
  the factory can adopt the node in a follow-up.
- A cryptographic proof or a guarantee that a confirmed finding is real.
  Verification reduces false positives; it is not ground truth.
- A `verify` node inside `parallel`; findings fan-out is internal to the node.
- Per-verifier model selection beyond the `agent` descriptor.
- A new UI; the aggregate is an artifact and events.

## 4. Approaches

1. **One verifier per finding, fail-closed (chosen).** Independent runs,
   bounded concurrency, any failure fails the node; the aggregate is the
   source of truth for the repair loop.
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
  findings: string;              // artifact name: string[] or { findings: string[] }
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
  string[]` (the review verdict). Anything else is `ARTIFACT_VALIDATION_FAILED`
  before any run.
- Empty findings → an empty aggregate, no runs, `verify.completed`.
- `produces.schema` is validation-only; the aggregate is always the full
  `VerifyResult` (the parsed value is discarded), like command artifacts.
- The default `prompt` depends on `mode`: verify asks whether the finding is
  real; refute asks the verifier to actively disprove it. The default is a
  short instruction with the finding and the JSON reply shape. The verifier
  agent's system prompt carries the role.

## 6. Execution

`streamWorkflow` dispatches a verify node before agent steps (and inside loops).
The node follows the existing step preflight order:

1. Evaluates `when`; false → `verify.skipped`, no artifact.
2. Resolves capabilities (node ∩ workflow input). Invalid capabilities →
   `INVALID_DESCRIPTOR`.
3. Unknown agent → `UNKNOWN_AGENT`.
4. Resolves the findings artifact and validates it; malformed/missing →
   `verify.failed` `ARTIFACT_VALIDATION_FAILED`. The name is checked for
   availability at definition time (`INVALID_DESCRIPTOR`).
5. Checks the workflow budget; an exhausted remainder fails `BUDGET_EXCEEDED`
   before `verify.started`. The effective run budget is
   `composeBudgets(node.budget, workflowRemaining)`; each verifier gets it.
   Concurrency can overshoot by the in-flight runs, like a parallel group.
6. Emits `verify.started` and runs one verifier per finding with bounded
   concurrency; each run uses
   `foundry.run(agent, { prompt, directory, files, signal, budget, capabilities })`.
   Results are stored by input index. The run must complete; a failed/aborted
   run or an unparseable verdict fails the node and aborts the pool.
7. Aggregates in input order and stores the artifact; sums the run usage into
   the workflow aggregate; emits `verify.completed`.

**Cancellation:** the pool has its own `AbortController`, combined with
`input.signal` for each run. On the first verifier failure or invalid verdict,
the node records that error, aborts the pool, and waits for the in-flight runs
to settle; it does not start new ones. Completed runs keep their
`verify.finding.completed` events and their usage is still added to the
workflow aggregate (the caller paid for them); no aggregate artifact is stored.
A caller abort (`input.signal`) is different: stop starting runs, pass the
signal to in-flight runs, and complete the workflow as aborted with no
`verify.failed`.

**Verifier run errors:** a run that fails with `BUDGET_EXCEEDED` is reported as
`BUDGET_EXCEEDED` (with the verifier index in details); any other run failure,
an aborted run not caused by the caller, or an unparseable/invalid verdict is
`VERIFY_FAILED`. The first error wins; later pool aborts are not reported.

**Verdict parsing:** `FindingVerdict` is `z.object({ verdict: z.enum([...]),
reason: z.string().min(1) })`: extra keys are tolerated and stripped, but a
missing/unknown verdict or an empty reason is `VERIFY_FAILED`. The parsed
`verdict`/`reason` are stored; other keys are discarded.

**Prompts:** a custom `prompt` supplies the scenario and is always followed by
the framework's reply-shape instruction ("reply with a single JSON object
{...}"), so custom prompts cannot forget the contract. The default prompt is
the mode-specific scenario. `findings` is a static artifact name in phase 1 (no
resolver function); its availability is checked at definition time.
`verify.finding.completed` events are emitted as each verifier finishes
(completion order), each carrying its input `index`; the aggregate is stored in
input order.

The verifier agent is read-only by convention (`agents/verifier.md`: read,
grep, glob). A write-capable agent is allowed by the framework but defeats the
purpose; the docs say so.

### Error taxonomy

| Situation | Code |
|---|---|
| Missing/invalid findings artifact | `ARTIFACT_VALIDATION_FAILED` |
| `findings` name unavailable at definition time | `INVALID_DESCRIPTOR` |
| Unknown agent | `UNKNOWN_AGENT` |
| Workflow budget exhausted | `BUDGET_EXCEEDED` |
| Verifier run failed / aborted unexpectedly | `VERIFY_FAILED` (new; kind environment, non-retryable) |
| Verifier run failed with `BUDGET_EXCEEDED` | `BUDGET_EXCEEDED` (preserved; details include the index) |
| Unparseable/invalid verdict | `VERIFY_FAILED` |
| Caller abort | aborted workflow |

`VERIFY_FAILED` is added to `FoundryErrorCode`.

## 7. Workflow Integration

- `WorkflowNode` includes `VerifyDescriptor`; `LoopStep = StepDescriptor |
  CommandDescriptor | VerifyDescriptor`; `ParallelDescriptor.steps` remains
  agent steps and rejects verify.
- The roadmap H8b row is corrected to per-finding review verification (it
  currently describes a command-result comparison); the H8a command gate's
  `failOnError`/exit result already covers command outcome checks.
- `defineWorkflow` validates: unique id, non-empty `agent`, `findings` non-empty
  and available at that point (like `consumes`), `produces.name`, function
  `prompt` if present, `mode`, integer `concurrency` 1..16, `when`,
  `capabilities`/`budget` shapes; rejects `capture` and unknown keys; rejects
  verify in `parallel`.
- `workflow.output` may reference the aggregate; the default output handles a
  trailing verify node.
- Events (with loop tags):
  - `verify.started { workflowID, verifyID, findings: number, mode, loopID?, iteration? }`
  - `verify.finding.completed { workflowID, verifyID, index, verdict, model?, usage?, loopID?, iteration? }`
  - `verify.completed { workflowID, verifyID, artifact: { name, value: VerifyResult }, confirmed, refuted, loopID?, iteration? }`
  - `verify.failed { workflowID, verifyID, error, loopID?, iteration? }`
  - `verify.skipped { workflowID, verifyID, loopID?, iteration? }`
- `WorkflowResult.usage` includes the verifier runs; `WorkflowResult.artifacts`
  includes the aggregate; a failed workflow puts its aggregate in the error
  details if one was produced? A node failure before completion has no
  aggregate; the error details name the index.
- A repair step can consume the aggregate:
  `when: ({ artifacts }) => artifacts.verified.confirmed.length > 0`,
  `prompt` using `confirmed` rather than `findings`.

## 8. Security and Limits

- Findings are **untrusted text** from another agent. A finding can contain
  prompt injection aimed at the verifier. The verifier is a separate read-only
  run and does not act on the finding; it only reports a verdict. Independence
  reduces anchoring, not malicious input.
- Verification is not proof. A confirmed finding can still be wrong; a refuted
  one can still be real. The aggregate is evidence for a workflow decision.
- Cost is N verifier runs per verification, plus the reviewer. Concurrency and
  budgets bound it; the workflow budget is shared, and concurrent runs can
  overshoot by the in-flight set.
- The verifier's verdict/reason and the findings may contain sensitive text;
  they are artifacts like any other.

## 9. Testing

- Types/validation: fields, unknown keys, `concurrency` bounds, unavailable
  findings name, verify in parallel rejected, loop accepted, output/default,
  collisions.
- Findings parsing: `string[]`, `{ findings }`, empty, malformed, duplicates.
- Execution (fake Foundry): one run per finding; input order preserved; prompt
  receives finding/index/mode; verify and refute default prompts; concurrency
  bound and ordering; usage summed; capabilities/budget passed; `when` skip.
- Failure: a run failure, non-completed status, unparseable verdict, or a
  signal abort fails `VERIFY_FAILED` and aborts the pool; caller abort →
  aborted workflow; malformed findings before any run.
- Events: order/tags/artifact; `verify.completed.confirmed/refuted`; loop tags.
- Gated isolated: a stub reviewer emits two findings and a stub verifier returns
  verdicts; one confirmed and one refuted; the aggregate is exposed; teardown.
- Docs and threat model.

## 10. Phasing

1. `VerifyDescriptor`/`FindingVerdict`/`VerifyResult`, findings parsing,
   prompt defaults, the verifier pool with fake Foundry, usage/errors; tests.
2. Workflow node/validation/events/loops/output, fakeFoundry updates; tests.
3. Gated isolated test, reference verifier agent, guides, threat model, roadmap.

## 11. Decisions

- One independent verifier per finding; bounded concurrency; fail-closed.
- Cancellation aborts the pool; completed verifier usage is still recorded.
- Preflight order matches agent steps: `when` → capabilities → unknown agent →
  findings → budget.
- Verdicts tolerate extra keys but require a valid verdict and non-empty reason.
- Custom prompts always get the framework's reply-shape suffix.
- `findings` is a static artifact name in phase 1; finding events are
  completion-ordered, the aggregate input-ordered.
- `verify` and `refute` are the same node with different default prompts.
- The aggregate exposes `confirmed`/`refuted`; the workflow decides.
- Findings may be `string[]` or `{ findings: string[] }`; a malformed artifact
  fails before any run.
- Verifier runs share the workflow budget/capabilities; concurrency can
  overshoot by the in-flight set.
- `VERIFY_FAILED` is a new non-retryable code.
- Verify nodes are sequential-only (not in `parallel`).
- Verification is evidence, not proof; findings are untrusted input.
