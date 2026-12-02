# Agent Instructions

Foundry is a TypeScript framework for defining and running LLM agents and
workflows on top of the OpenCode SDK. This file is for anyone — human or agent —
changing the repository. `CONTRIBUTING.md` holds the full contribution guide;
this file holds the rules that are easy to lose.

## Never lose deferred work

Any deferred finding, known limitation, follow-up, or "we should fix this later"
**must be written to a tracked file before the task or PR is considered done.**
Chat messages, PR comments, code review replies and git-ignored execution
ledgers are not storage: they disappear or are never read again.

Persist it in one of these, in order of preference:

1. **A scheduled roadmap item** — add a row to `docs/roadmap.md` (`Later` is
   usually right) with a stable ID, one-line description, source, dependencies
   and size.
2. **An area follow-up list** — add a row to the relevant
   `docs/<area>-followups.md` (for example
   `docs/isolated-executor-followups.md`) with a stable `FUP-n` ID, the gap, the
   source (review/commit/task) and a rough size. These are known gaps that are
   not scheduled yet.
3. **A GitHub issue** — when the item needs discussion or is larger than a
   follow-up row.

Rules:

- Before finishing a task or PR, re-read the deferred findings from its reviews
  and make sure each one is either fixed, in `docs/roadmap.md`, in an area
  follow-up file, or in an issue. Silent discards are defects.
- When a follow-up is fixed, remove or close its entry and cite the PR that
  fixed it.
- Do not invent a new follow-up file per task; extend the area file or the
  roadmap.
- The rule applies to documentation gaps, test gaps, security residuals and
  "nice to have" items equally.

## Definition of done

A change is ready when the checklist in `CONTRIBUTING.md` passes:

```sh
mise run test
mise run typecheck
mise run build
mise run test-examples   # if examples/ changed
mise run docs-check      # if the public API or docs changed
```

Plus: public API changes carry JSDoc, affected guides are updated, and any
deferred item is persisted as above.

## Code conventions

- No comments in `src/` except JSDoc on exported/public symbols.
- Keep files focused and follow the existing module layout.
- Do not add dependencies without discussing why the existing ones cannot do
  the job.
- Prefer small, independently reviewable PRs; squash-merge them.
- Do not commit credentials, `.env` files, generated secrets or machine-specific
  paths. Examples must work from a clean checkout.
- Security-sensitive behaviour is documented in `SECURITY.md` and
  `docs/security/threat-model.md`; update them when boundaries change.

## Where things live

- `src/` — the package; `src/runtime/isolated/` is the container executor.
- `isolated/` — the runner image (server, relays, proxy, guard plugin).
- `test/` — unit tests; `test/integration/` is gated and excluded from `mise run test`.
- `docs/guide/` — hand-written guides; `docs/api/` is generated, never edit it.
- `docs/superpowers/specs/` and `plans/` — design records; do not rewrite them
  to hide history, add a new dated spec instead.
- `docs/roadmap.md` — the working list; keep it current.
