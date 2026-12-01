# Foundry Roadmap — Design

**Date:** 2026-12-01
**Status:** Accepted
**Deliverable:** `docs/roadmap.md` (tracked, hand-maintained)

---

## 1. Intent

Foundry's remaining work is currently scattered: each spec ends with its own
deferred list, issue #28 carries a separate hardening backlog, and the plans are
all closed. There is no single place that says what we are doing next, in what
order, or why.

This design creates one working roadmap so that every future task can be traced
to a line in it. The roadmap is written for us, not for an audience; it is
allowed to be blunt, link to specs, and change often.

## 2. Goals

- One ordered backlog combining the specs' deferred items and issue #28.
- Every item has a stable ID, a one-line description, its source, its
  dependencies, and a rough size.
- Sequencing follows **approach B** (agreed): cheap hardening first, then
  features, with isolated execution specced next alongside the agent-library
  increment.
- A separate "Before going public" gate checklist, because some items are
  release blockers regardless of feature order.
- Cheap to maintain: editing one table, not five specs.

## 3. Non-Goals

- Replacing the specs or issue #28 as design records. The roadmap links to them.
- Promising dates or estimates in calendar time.
- Generating the roadmap from GitHub issues (no automation; it is a document).
- Recording completed work as a changelog. Done items are removed or moved to a
  short "Done" line, not narrated.
- Public-facing marketing roadmap.

## 4. Constraints

- Lives in `docs/roadmap.md`, outside `docs/api/` so it is not touched by
  `docs:check`.
- GitHub-rendered markdown; relative links only.
- No new tooling or dependencies.
- Hand-maintained: updating it is part of "done" for an item (add to
  `CONTRIBUTING.md` definition of done as a one-line edit).

## 5. Structure

```
# Roadmap
Purpose + how to use (one paragraph, status legend)
## Principles        (approach B, one short list)
## Now               (table: 3–6 items actively queued)
## Next              (table: specced or near-specced work)
## Later             (table: parked, not yet sized)
## Before going public (release gate checklist)
## Open decisions    (package name, deterministic test model, …)
## Done              (one line per finished item, newest first)
```

Columns for the tables: **ID**, **Item**, **Closes / source**, **Depends on**,
**Size** (S/M/L). IDs are `H` (hardening), `F` (features), `S` (supporting), and
are never reused once retired.

## 6. Proposed item inventory

### Now — cheap hardening

| ID | Item | Source |
|----|------|--------|
| H1 | Factory clean check matches only the final `STATUS:` line | #28 quick fix |
| H2 | Structured, fail-closed verdict artifact (Zod) + fenced-JSON extraction; migrate factory/reviewer off text matching | #28 (3), control-flow §8, orchestration §8, agent-library §8 |
| H3 | Error classes, retry with backoff, ordered model fallback per tier, startup model check | #28 (2) |
| H4 | Safe defaults outside `embedded` (deny/ask) + the trade-off documented loudly | #28 (before public) |
| H5 | `SECURITY.md` + threat model per executor mode | #28 (before public) |

### Next — bigger hardening, then the first feature increment

| ID | Item | Source |
|----|------|--------|
| H6 | Client runtime mode (currently throws `RUNTIME_BOOT_FAILED`) — prerequisite for isolation | core design §3 non-goals, core plan |
| H7 | Isolated executor mode: credential-free container, tool-call guards, model proxy, per-turn capabilities | #28 (1, 8) |
| H8 | Harness-run command gate (tests/lint) + verify/refute step types | #28 (4) |
| H9 | Repo-state artifacts (diff / commit / tree hash) | #28 (5) |
| H10 | Budgets on steps and workflows; per-run usage record | #28 (6, 7) |
| F1 | Product and Security agents | agent-library §8 ("next increment") |

### Later — parked

| ID | Item | Source |
|----|------|--------|
| F2 | `foundry.config.ts` project config | agent-library §8 |
| F3 | Agents-as-tools / dynamic delegation | orchestration §9, agent-library §8 |
| F4 | Human-in-the-loop checkpoints | orchestration §9 |
| F5 | Run persistence/resumability + workflow registry | orchestration §9, core §11 |
| F6 | Retry/continue-on-error policies at the workflow level | orchestration §9 |
| F7 | Declarative workflow authoring | orchestration §9 |
| F8 | Pluggable artifact stores | orchestration §9 |
| S1 | Evals | core §11 |
| S2 | CLI / bin (interfaces layer) | progress-output non-goals, core §11 |
| S3 | Docs site phase 2 (hosted, search, versioning) | docs design §2 non-goals |
| S4 | Nested loops (currently rejected by validation) | control-flow §8 |
| S5 | Docs link-exists check folded into `docs:check` | docs design §6 |

### Before going public — release gate

- [ ] npm scope and package name confirmed (or renamed) — core design §10
- [ ] Safe defaults shipped (H4) and `SECURITY.md` (H5) in place
- [ ] Personal environment details removed from examples and guides — #28
- [ ] Threat model covers what each executor mode does and does not protect
- [ ] All `Now` and `Next` hardening items closed

### Open decisions

- Package name/scope (blocks publish only)
- Deterministic test model for runtime integration tests
- Whether nested loops are worth their complexity

## 7. Sequencing rationale

Approach B spends a small amount on hardening immediately, because the current
fail-open review gate and allow-all default are real defects users can hit
today, then starts the two large workstreams — isolation (H6 → H7) and the agent
library increment (F1) — once the cheap items are off the board. H7 is
sequenced after H6 because isolated mode reuses the client path; F1 is allowed
to overlap with H6/H7 because it touches different layers. Budgets/telemetry
(H10) deliberately follow repo-state artifacts (H9), since telemetry wants the
new event shapes.

Everything in `Later` is parked until the `Next` hardening is done; none of it
is a release blocker.

## 8. Maintenance rules

- Starting an item: move it from `Next` to `Now` (or add a `Now` row).
- Finishing an item: move it to `Done` with the PR number.
- New deferred items found in a spec or review: add to `Later` in the same PR.
- The roadmap is not a status report for others; it may be rewritten freely.

## 9. Open questions for the human partner

- Should issue #28 be closed once the roadmap exists (becoming the narrative
  rationale), or stay open as an epic with the roadmap as the working view? My
  call: keep it open, link it from the roadmap, and stop using its checkboxes.
- Should the roadmap also carry the two "non-blocking" agent-library defaults
  (reviewer tier, engineer verification instructions) as tiny items? My call:
  yes, as one `Later` line each, so they do not vanish.
