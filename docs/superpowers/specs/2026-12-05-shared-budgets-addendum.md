# Shared and Descendant Budgets — Addendum

**Date:** 2026-12-05
**Status:** Accepted
**Follow-ups:** H13, H14
**Supersedes:** [Budgets and telemetry design](2026-12-03-budgets-telemetry-design.md) §3, only for the two non-goals it lists: strict shared parallel/verifier budgeting and descendant session accounting.

---

## 1. H13 — shared budgets

Parallel groups and verifier pools now split the workflow remainder's additive
dimensions across consumers:

- **Parallel group:** each branch receives `remaining / branchCount` for cost,
  tokens and turns. `maxDurationMs` is shared wall-clock and is not divided.
- **Verifier pool:** each verifier run receives the remaining additive budget
  divided by the number of runs that can still start concurrently, recomputed
  from captured spend before the run starts. Duration stays the workflow
  remainder.

A zero or undersized share is rejected as `BUDGET_EXCEEDED` before the run
starts; token and turn shares are not rounded up. Equal shares are not reclaimed:
a branch or verifier that would fit within the group total can still fail its own
share. The split prevents a group or pool from multiplying the remaining budget
by its concurrency; a single provider step already in flight can still overshoot
before the next usage event arrives. That residual is documented as a runtime
limitation, not a new follow-up.

## 2. H14 — descendants

When the host exposes a session list, the runtime walks the primary session's
children recursively and sums their cumulative usage into both the attempt
baseline and final reconciliation. That makes subagent spend part of the run,
step and workflow budgets in embedded/client mode.

The isolated executor denies `task` and `subagent`, so its production path has no
descendants. Hosts without a session list keep primary-only accounting.

Final reconciliation can trip a budget after the last event, so the runtime
checks the reconciled total and fails `BUDGET_EXCEEDED` before reporting a
completed run.

## 3. Limits

- Provider-reported usage is still the source; a compromised provider can
  under-report.
- A single in-flight provider step can overshoot before the next event.
- Session-list pagination is bounded by the host API; cycles are guarded with a
  visited set.
- Descendant sessions created after final reconciliation (for example a detached
  task) are not counted.

## 4. Tests

`divideBudget` has unit coverage for additive splitting, minimum shares and
duration. Parallel branch tests assert divided run budgets; verifier tests assert
concurrency division. A runtime test covers descendant usage tripping a run
budget.
