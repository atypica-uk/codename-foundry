# Contributing

Thanks for your interest in `@atypica/foundry`. This document covers local setup,
the checks a change must pass, and how changes land.

## Dev setup

Node ≥ 24 and pnpm are managed by [mise](https://mise.jdx.dev/):

```sh
mise install          # install the pinned node + pnpm versions
mise run install      # install dependencies (`pnpm install`)
```

Run tasks with `mise run <task>`:

| Task               | What it does                                              |
| ------------------ | --------------------------------------------------------- |
| `install`          | Install dependencies (`pnpm install`).                    |
| `install-root`     | Install only the root package dependencies.               |
| `test`             | Unit tests (offline, no secrets).                         |
| `typecheck`        | `tsc --noEmit`.                                           |
| `build`            | Bundle with tsup.                                         |
| `test-examples`    | Build, then typecheck `examples/` against the public API. |
| `docs`             | Regenerate the TypeDoc API reference (`docs/api`).        |
| `docs-check`       | Regenerate and fail on any diff in `docs/api`.            |
| `pack-smoke`       | Pack, then typecheck and import the tarball in a clean project. |
| `pack-smoke-fixture` | Sync the pinned pack-smoke fixture with `package.json`.        |
| `test-integration` | Opt-in integration tests that call a real model.          |
| `factory`          | Manual smoke test: build, then run the reference factory. |
| `example`          | Manual smoke test: build, then run `examples/run.ts`.     |

`test-integration` and `factory` are opt-in (they call a real model) and are not
part of the default checks. See the README for API-key setup. CI runs the gated
isolated suite (`test-isolated-integration`) on Linux, where container-created
Unix sockets can be reached from the host.

If `package.json` dependencies or peer ranges change, regenerate the
`pack-smoke` fixture so its pinned tree and ranges stay in sync:

```sh
mise run pack-smoke-fixture
```

## Definition of done

A change is ready to merge when:

- [ ] `mise run test` passes.
- [ ] `mise run typecheck` passes.
- [ ] `mise run build` passes.
- [ ] `mise run test-examples` passes (if `examples/` changed).
- [ ] `mise run pack-smoke` passes (if packaging or the public API changed).
- [ ] `mise run docs-check` passes (if the public API changed).
- [ ] New or changed public API has JSDoc.
- [ ] Affected `docs/guide/` pages are updated.
- [ ] `docs/roadmap.md` updated if the work starts, finishes, or defers an item.
- [ ] Deferred findings are persisted in the roadmap, an area follow-up file, or an issue (see `AGENTS.md`).

## Comment rule

Do not add comments in `src/` — the only exception is JSDoc on exported/public
symbols (the API reference is generated from it).

## PR flow

- Keep PRs small and focused on a single change.
- PRs are **squash-merged** into `main`.
- Use the PR template checklist and fill in the summary.

## Release

Releases are published from `main` after the default checks pass:

1. Confirm npm access with `npm whoami` and `npm owner ls @foundry`, or rename
   the package.
2. Update `package.json` and `src/index.ts` versions, add a `CHANGELOG.md` entry,
   run `mise run docs`, and commit the regenerated `docs/api` tree.
3. Run `mise run pack-smoke` to install the packed tarball in a clean temp
   project, typecheck a consumer and import the package.
4. Run `npm pack --dry-run` and confirm the tarball contains only `dist`,
   `README.md`, `LICENSE`, `CHANGELOG.md` and `package.json`.
5. Publish with `npm publish` (the scoped package is configured for public
   access). The `prepublishOnly` script re-runs the checks first.
