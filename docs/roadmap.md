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

## Now

| ID | Item | Closes / source | Depends on | Size |
|----|------|-----------------|------------|------|
| H1 | Factory clean check matches only the final `STATUS:` line | #28 (lesson 3, quick fix); `examples/factory.ts:48` | — | S |
| H2 | Structured, fail-closed verdict artifact (Zod) plus fenced-JSON extraction; migrate factory/reviewer off text matching | #28 (lesson 3); `docs/superpowers/specs/2026-11-29-foundry-control-flow-design.md` §8; `docs/superpowers/specs/2026-11-29-foundry-orchestration-design.md` §8; `docs/superpowers/specs/2026-11-29-foundry-agent-library-design.md` §8 | H1 | M |
| H3 | Error classes, retry with backoff, ordered model fallback per tier, startup model check | #28 (lesson 2) | — | M |
| H4 | Safe defaults outside `embedded` (deny or ask) with the trade-off documented loudly | #28 (Before going public) | — | S |
| H5 | `SECURITY.md` plus a threat model per executor mode | #28 (Before going public) | H4 | S |

## Next

| ID | Item | Closes / source | Depends on | Size |
|----|------|-----------------|------------|------|
| H6 | Client runtime mode (currently throws `RUNTIME_BOOT_FAILED`) | `docs/superpowers/specs/2026-11-28-foundry-core-design.md` §4.4; `docs/superpowers/plans/2026-11-28-foundry-core.md` (client-mode note) | — | M |
| H7 | Isolated executor mode: credential-free container, tool-call guards, model proxy, per-turn capabilities | #28 (lessons 1 and 8) | H6 | L |
| H8 | Harness-run command gate (tests/lint) plus verify and refute step types | #28 (lesson 4) | H2 | L |
| H9 | Repo-state artifacts: diff, commit or tree hash alongside text | #28 (lesson 5) | — | M |
| H10 | Budgets on steps and workflows; per-run usage record | #28 (lessons 6 and 7) | H9 | M |
| F1 | Product and Security agents | `docs/superpowers/specs/2026-11-29-foundry-agent-library-design.md` §8 | H2 | M |

## Later

| ID | Item | Closes / source | Depends on | Size |
|----|------|-----------------|------------|------|
| F2 | `foundry.config.ts` project config | `docs/superpowers/specs/2026-11-29-foundry-agent-library-design.md` §8 | — | S |
| F3 | Agents-as-tools and dynamic delegation | `docs/superpowers/specs/2026-11-29-foundry-orchestration-design.md` §9; `docs/superpowers/specs/2026-11-29-foundry-agent-library-design.md` §8 | F1 | L |
| F4 | Human-in-the-loop checkpoints | `docs/superpowers/specs/2026-11-29-foundry-orchestration-design.md` §9 | H7 | L |
| F5 | Run persistence, resumability and a workflow registry | `docs/superpowers/specs/2026-11-29-foundry-orchestration-design.md` §9; `docs/superpowers/specs/2026-11-28-foundry-core-design.md` §11 | — | L |
| F6 | Workflow-level retry and continue-on-error policies | `docs/superpowers/specs/2026-11-29-foundry-orchestration-design.md` §9 | H3 | M |
| F7 | Declarative workflow authoring | `docs/superpowers/specs/2026-11-29-foundry-orchestration-design.md` §9 | — | L |
| F8 | Pluggable artifact stores | `docs/superpowers/specs/2026-11-29-foundry-orchestration-design.md` §9 | H9 | M |
| S1 | Evals | `docs/superpowers/specs/2026-11-28-foundry-core-design.md` §11 | F1 | L |
| S2 | CLI and bin (interfaces layer) | `docs/superpowers/specs/2026-11-29-foundry-progress-output-design.md` §2; `docs/superpowers/specs/2026-11-28-foundry-core-design.md` §11 | F2 | L |
| S3 | Docs site phase 2: hosted, search, versioning | `docs/superpowers/specs/2026-11-29-foundry-docs-design.md` §2 | — | M |
| S4 | Nested loops (currently rejected by validation) | `docs/superpowers/specs/2026-11-29-foundry-control-flow-design.md` §8 | — | M |
| S5 | Docs link-exists check folded into `docs:check` | `docs/superpowers/specs/2026-11-29-foundry-docs-design.md` §6 | — | S |
| F9 | Agent-library defaults: reviewer tier and engineer verification instructions | `docs/superpowers/specs/2026-11-29-foundry-agent-library-design.md` §8 | — | S |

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
