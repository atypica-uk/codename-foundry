# Contributing

Thanks for your interest in `@foundry/core`. This document covers local setup,
the checks a change must pass, and how changes land.

## Dev setup

Node ≥ 24 and pnpm are managed by [mise](https://mise.jdx.dev/):

```sh
mise install          # installs node + pnpm, then `pnpm install`
```

Run tasks with `mise run <task>`:

| Task              | What it does                                              |
| ----------------- | --------------------------------------------------------- |
| `test`            | Unit tests (offline, no secrets).                         |
| `typecheck`       | `tsc --noEmit`.                                           |
| `build`           | Bundle with tsup.                                         |
| `test-examples`   | Build, then typecheck `examples/` against the public API. |
| `docs`            | Regenerate the TypeDoc API reference (`docs/api`).        |
| `docs-check`      | Regenerate and fail on any diff in `docs/api`.            |
| `test-integration`| Opt-in integration tests that call a real model.          |
| `factory`         | Manual smoke test: build, then run the reference factory. |

`test-integration` and `factory` are opt-in (they call a real model) and are not
part of the default checks. See the README for API-key setup.

## Definition of done

A change is ready to merge when:

- [ ] `mise run test` passes.
- [ ] `mise run typecheck` passes.
- [ ] `mise run build` passes.
- [ ] `mise run test-examples` passes.
- [ ] `mise run docs-check` passes.
- [ ] New or changed public API has JSDoc.
- [ ] Affected `docs/guide/` pages are updated.

## Comment rule

Do not add comments in `src/` — the only exception is JSDoc on exported/public
symbols (the API reference is generated from it).

## PR flow

- Keep PRs small and focused on a single change.
- PRs are **squash-merged** into `main`.
- Use the PR template checklist and fill in the summary.
