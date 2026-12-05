# Verify Nodes in Parallel Groups — Addendum

**Date:** 2026-12-05
**Status:** Accepted
**Roadmap item:** H17
**Supersedes:** [Verify and refute steps](2026-12-04-verify-refute-steps-design.md) §3 and §11, only where they reject verify nodes in `parallel`.

---

## 1. Why

The original verify design rejected `type: "verify"` inside a `parallel` group
because the node already fans out over findings. H17 reverses that decision:
review panels and other parallel branches often need independent verification of
findings produced before the group, and forcing the verifier into a separate
sequential node loses the group's wait-all and event-tagging semantics.

## 2. Decision

`ParallelDescriptor.steps` is a `ParallelStep[]`, where
`ParallelStep = StepDescriptor | VerifyDescriptor`. Command nodes remain
sequential and are still rejected in a parallel group.

## 3. Constraints

- A verify branch reads findings available **before** the group. A static
  `findings` name must already be in the pre-group artifact scope; a resolver is
  not statically checked, but it reads the same pre-group snapshot at branch
  start.
- A verify branch cannot read a sibling branch's artifact. A step branch also
  cannot `consumes` a verify sibling's aggregate.
- Every branch still produces a distinct artifact that does not shadow another
  branch or any pre-group artifact.
- Nested loops and parallel groups, command branches and repository capture are
  unchanged: all remain rejected.
- The verify node's own `when`, `prompt`, `mode`, `concurrency`, `capabilities`,
  `budget` and `model` work as they do at the top level.

## 4. Runtime

- `runBranch` dispatches `executeVerify` for a verify branch and threads the
  group's `parallelID`, group-start usage and workflow start into it.
- The group keeps wait-all semantics: a failing verify branch emits
  `verify.failed`, the other branches still settle, then `parallel.completed`
  reports the failure and the workflow fails.
- A skipped verify branch emits `verify.skipped` and produces no artifact.
- A caller abort propagates into the verifier pool; the group completes as
  aborted with captured usage and no `verify.failed`.
- All five verify event variants carry `parallelID` when inside a group.
- Budgets start from the group-start remainder. The verifier pool's concurrency
  adds to the other branches' concurrency, so spend can multiply across branches;
  strict shared tracking remains H13.
- Usage from every verifier run is added to the workflow aggregate, including a
  failed or aborted branch.

## 5. Security

A parallel verify branch increases the number of in-flight model calls: each
branch pool runs independently. Treat the combined concurrency and cost as the
branch concurrency plus the largest verify pool, check `VerifyDescriptor.model`
like any other egress selector, and keep findings and reasons untrusted.

## 6. Tests

Covered by workflow validation (acceptance, sibling reads/consumes, artifact
collisions, commands still rejected) and runtime tests (verify plus step branch,
failure wait-all, skip, throwing `when`, resolver sibling isolation, caller abort,
usage aggregation and `parallelID` tags).
