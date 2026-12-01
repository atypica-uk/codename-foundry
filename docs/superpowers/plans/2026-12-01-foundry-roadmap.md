# Foundry Roadmap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a single tracked roadmap combining the specs' deferred items with issue #28, and make maintaining it part of the docs workflow.

**Architecture:** One hand-written markdown file (`docs/roadmap.md`) with Now/Next/Later tables keyed by stable IDs, a release-gate checklist, open decisions, and a short done list. `CONTRIBUTING.md` gains one line making roadmap updates part of "done". No tooling, no generated files.

**Tech Stack:** Markdown, mise tasks (verification only).

**Spec:** `docs/superpowers/specs/2026-12-01-foundry-roadmap-design.md`

## Global Constraints

- Roadmap lives at `docs/roadmap.md`, outside `docs/api/` (so `docs:check` never sees it).
- GitHub-rendered markdown; relative links only; no HTML.
- No new tools or dependencies; no generated content.
- IDs are `H` (hardening), `F` (features), `S` (supporting); never reused once retired.
- Every table row's source column must name a file path plus a section/line reference that exists in this repo, or `#28 <lesson>` for issue-only items.
- The roadmap is internal working material: blunt prose, no marketing.
- Resolved decisions from the design: issue #28 stays open as the narrative rationale (link it; stop using its checkboxes); the two non-blocking agent-library defaults (reviewer tier, engineer verification instructions) are parked in `Later`.

## Review Focus

- A reader clicks a source reference and it resolves to a real file and heading (most likely failure: anchor drift or a renamed spec).
- The roadmap claims an already-implemented item is pending, or contradicts a spec's explicit deferral.
- An ID is duplicated or silently reused, breaking PR cross-references.
- A description containing `|` breaks the table; cells must be pipe-free.
- The new file is accidentally picked up by `docs:check`, `test-examples`, or the build.

---

### Task 1: Write `docs/roadmap.md`

**Files:**
- Create: `docs/roadmap.md`

**Interfaces:**
- Produces: stable IDs `H1`–`H10`, `F1`–`F8`, `S1`–`S5` that future PRs reference; heading structure `Principles`, `Now`, `Next`, `Later`, `Before going public`, `Open decisions`, `Done`.

- [ ] **Step 1: Create the file with its fixed framing sections**

Create `docs/roadmap.md` with this exact opening (one-sentence purpose, then the legend), followed by the `## Principles` section:

```markdown
# Foundry Roadmap

The single working list for Foundry: what we are doing next, why, and what it
closes. Every future task should trace to a row here. Source references point
at the design record; update them when a spec changes.

**Status:** `Now` is queued work, `Next` is specced or near-specced, `Later` is
parked. IDs are stable and never reused. Size: S ≈ under a day, M ≈ a few days,
L ≈ needs its own spec first.

## Principles

1. Harden before growing: cheap hardening first, then features.
2. Client mode before isolated mode: isolation reuses the client path.
3. Nothing in `Later` blocks a release; nothing in `Before going public` ships
   without being closed.
```

- [ ] **Step 2: Add the `## Now` table with these five rows**

Columns: `ID | Item | Closes / source | Depends on | Size`.

```markdown
| H1 | Factory clean check matches only the final `STATUS:` line | #28 (lesson 3, quick fix); `examples/factory.ts:48` | — | S |
| H2 | Structured, fail-closed verdict artifact (Zod) plus fenced-JSON extraction; migrate factory/reviewer off text matching | #28 (lesson 3); `docs/superpowers/specs/2026-11-29-foundry-control-flow-design.md` §8; orchestration design §8; agent-library design §8 | H1 | M |
| H3 | Error classes, retry with backoff, ordered model fallback per tier, startup model check | #28 (lesson 2) | — | M |
| H4 | Safe defaults outside `embedded` (deny or ask) with the trade-off documented loudly | #28 (Before going public) | — | S |
| H5 | `SECURITY.md` plus a threat model per executor mode | #28 (Before going public) | H4 | S |
```

- [ ] **Step 3: Add the `## Next` table with these six rows**

```markdown
| H6 | Client runtime mode (currently throws `RUNTIME_BOOT_FAILED`) | `docs/superpowers/specs/2026-11-28-foundry-core-design.md` §3; core plan | — | M |
| H7 | Isolated executor mode: credential-free container, tool-call guards, model proxy, per-turn capabilities | #28 (lessons 1 and 8) | H6 | L |
| H8 | Harness-run command gate (tests/lint) plus verify and refute step types | #28 (lesson 4) | H2 | L |
| H9 | Repo-state artifacts: diff, commit or tree hash alongside text | #28 (lesson 5) | — | M |
| H10 | Budgets on steps and workflows; per-run usage record | #28 (lessons 6 and 7) | H9 | M |
| F1 | Product and Security agents | `docs/superpowers/specs/2026-11-29-foundry-agent-library-design.md` §8 | H2 | M |
```

- [ ] **Step 4: Add the `## Later` table with these thirteen rows**

```markdown
| F2 | `foundry.config.ts` project config | agent-library design §8 | — | S |
| F3 | Agents-as-tools and dynamic delegation | orchestration design §9; agent-library design §8 | F1 | L |
| F4 | Human-in-the-loop checkpoints | orchestration design §9 | H7 | L |
| F5 | Run persistence, resumability and a workflow registry | orchestration design §9; core design §11 | — | L |
| F6 | Workflow-level retry and continue-on-error policies | orchestration design §9 | H3 | M |
| F7 | Declarative workflow authoring | orchestration design §9 | — | L |
| F8 | Pluggable artifact stores | orchestration design §9 | H9 | M |
| S1 | Evals | core design §11 | F1 | L |
| S2 | CLI and bin (interfaces layer) | `docs/superpowers/specs/2026-11-29-foundry-progress-output-design.md` non-goals; core design §11 | F2 | L |
| S3 | Docs site phase 2: hosted, search, versioning | `docs/superpowers/specs/2026-11-29-foundry-docs-design.md` §2 | — | M |
| S4 | Nested loops (currently rejected by validation) | control-flow design §8 | — | M |
| S5 | Docs link-exists check folded into `docs:check` | docs design §6 | — | S |
| F9 | Agent-library defaults: reviewer tier and engineer verification instructions | agent-library design §8 | — | S |
```

- [ ] **Step 5: Add the release gate, open decisions and done sections**

```markdown
## Before going public

- [ ] npm scope and package name confirmed or renamed (core design §10)
- [ ] Safe defaults shipped (H4)
- [ ] `SECURITY.md` and threat model in place (H5)
- [ ] Personal environment details removed from examples and guides (#28)
- [ ] All `Now` and `Next` hardening items closed

## Open decisions

- Package name and scope (blocks publish only).
- Deterministic test model for runtime integration tests (core design §10).
- Whether nested loops justify their complexity (S4).

## Done

- Docs: TypeDoc, guides, README, CONTRIBUTING (#32, #33, #34, #35).
- Parallel groups (#29, #30).
- Progress output (#23, #24).
- Control flow: `when`, `loop`/`until` (#19, #20, #21, #22).
- Agent library: architect, engineer, reviewer (#14, #15, #17, #18).
- Orchestration and artifacts (#1–#13).
```

- [ ] **Step 6: Verify the tables render and IDs are unique**

Run:
```bash
grep -oE '^\| (H|F|S)[0-9]+' docs/roadmap.md | sort | uniq -d
```
Expected: no output (no duplicate IDs).

Run:
```bash
grep -nE '^\| (H|F|S)[0-9]+' docs/roadmap.md | wc -l
```
Expected: `24` (5 Now + 6 Next + 13 Later).

Run:
```bash
grep -nE '^\| (H|F|S)[0-9]+' docs/roadmap.md | grep -c '|'
```
Expected: `24`; then manually confirm no description cell contains an unescaped `|` by reading the three tables.

- [ ] **Step 7: Verify every source reference resolves**

For each file path named in the tables and sections, confirm it exists:
```bash
for f in docs/superpowers/specs/2026-11-28-foundry-core-design.md \
         docs/superpowers/specs/2026-11-29-foundry-control-flow-design.md \
         docs/superpowers/specs/2026-11-29-foundry-orchestration-design.md \
         docs/superpowers/specs/2026-11-29-foundry-agent-library-design.md \
         docs/superpowers/specs/2026-11-29-foundry-docs-design.md \
         docs/superpowers/specs/2026-11-29-foundry-progress-output-design.md \
         examples/factory.ts; do test -f "$f" && echo "ok $f" || echo "MISSING $f"; done
```
Expected: every line starts with `ok`.

Then confirm each cited section heading exists:
```bash
grep -l '^## ' docs/superpowers/specs/*.md >/dev/null && grep -h '^## ' docs/roadmap.md >/dev/null
```
Expected: exit 0; additionally re-read each cited `§` against the source and fix any mismatch.

- [ ] **Step 8: Commit**

```bash
git add docs/roadmap.md
git commit -m "docs: add the foundry roadmap"
```

---

### Task 2: Wire the roadmap into the contribution workflow

**Files:**
- Modify: `CONTRIBUTING.md` (definition-of-done checklist)
- Modify: `docs/superpowers/specs/2026-12-01-foundry-roadmap-design.md` (status line)

**Interfaces:**
- Consumes: `docs/roadmap.md` from Task 1.

- [ ] **Step 1: Add the roadmap line to the definition of done**

In `CONTRIBUTING.md`, inside the "Definition of done" checklist, add as the last item:

```markdown
- [ ] `docs/roadmap.md` updated if the work starts, finishes, or defers an item
```

- [ ] **Step 2: Mark the design accepted**

Change the design document's status line from `**Status:** Proposed` to `**Status:** Accepted`.

- [ ] **Step 3: Verify docs tasks and tests still pass**

Run:
```bash
mise run docs-check
```
Expected: exit 0, no diff under `docs/api/`.

Run:
```bash
mise run test && mise run typecheck
```
Expected: both pass.

- [ ] **Step 4: Commit**

```bash
git add CONTRIBUTING.md docs/superpowers/specs/2026-12-01-foundry-roadmap-design.md
git commit -m "docs: make roadmap maintenance part of done"
```

---

## Self-Review

**Spec coverage:**
- Single tracked file, Now/Next/Later structure, columns, stable IDs → Task 1 Steps 1–5.
- Approach B sequencing → Principles + item ordering in Steps 2–4.
- Release gate checklist and open decisions → Task 1 Step 5.
- Maintenance rules ("part of done") → Task 2 Step 1.
- Keep #28 open, park the two agent-library defaults → Global Constraints + `F9` row.
- No new tooling, outside `docs/api/` → Global Constraints and Task 2 Step 3 verification.

**Placeholder scan:** No TBD/TODO; every row's text, ID and source is fixed above. Prose outside the tables is the deliverable and is specified verbatim.

**Type consistency:** IDs are unique across all three tables (`H1`–`H10`, `F1`–`F9`, `S1`–`S5` = 24 rows). Dependency references (`H6`, `H9`, `H2`, `H3`, `F1`, `F2`, `H7`) all exist in the inventory.

**Review Focus coverage:** link/anchor resolution → Step 7; done-vs-pending contradiction → Steps 2–4 fixed inventories; duplicate IDs → Step 6; pipe-free cells → Step 6; accidental tooling pickup → Task 2 Step 3.
