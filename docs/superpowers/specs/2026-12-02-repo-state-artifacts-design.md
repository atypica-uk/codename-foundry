# Repo-State Artifacts — Design

**Date:** 2026-12-02
**Status:** Proposed
**Roadmap item:** H9
**Source:** issue #28 lesson 5

---

## 1. Intent

Workflow artifacts are text. A reviewer reads the engineer's reply, not what
actually changed in the repository. This design lets a step opt in to capturing
its repository state — HEAD, tree hash, status and diff — as a structured
artifact that later steps can consume and verify.

The harness captures the state; the agent does not certify its own changes.

## 2. Goals

- Opt-in per step: `StepDescriptor.capture?: RepoCapture[] | "all"`.
- After a successful step, the harness runs safe read-only Git in the run
  directory and stores one artifact named `<step.id>.repo`.
- `RepoState` carries `head`, `tree`, `dirty`, `status`, `changedFiles`, `diff`
  (truncated when large) as requested.
- A new `artifact.captured` event exposes the state on the stream.
- Capture failures fail the step with `REPO_STATE_FAILED`, never a stale or
  partial object.
- No capture unless requested; no commit creation.

## 3. Non-Goals

- Creating, amending, squashing or fixing commits.
- Working-tree hashing via index mutation (`git write-tree`, `git add`).
- Content of untracked files (they are listed; their content is not in `diff`).
- Repositories whose root is not the run directory (subdirectory runs, linked
  worktrees, parent-repo discovery). Capture fails closed; run at the root.
- Client-mode capture without a shared filesystem (rejected).
- Per-file diff limits, binary rendering, LFS handling beyond Git's output.
- Automatic capture on every step.

## 4. Shape

```ts
type RepoCapture = "head" | "tree" | "status" | "diff";

interface RepoState {
  head?: string;          // git rev-parse HEAD (omitted in an unborn repo)
  tree?: string;          // git rev-parse HEAD^{tree}
  dirty: boolean;         // changed files or status entries exist
  status?: string;        // rendered porcelain v1 lines
  changedFiles: string[]; // status paths plus all untracked files
  diff?: string;          // changes vs HEAD (or the empty tree), capped
  truncated?: boolean;    // diff exceeded the cap
}
```

- `capture: "all"` = all four. An array must be non-empty, known and unique.
- `changedFiles`, `dirty` and `status` are always computed and always present;
  `"status"` in the capture list is therefore accepted for readability but does
  not change the artifact. `head`/`tree`/`diff` are included only when requested
  (or via `"all"`).
- An **unborn repository** (no HEAD) omits `head`/`tree` and diffs against the
  empty tree, so `capture: "all"` works on a fresh `git init`.
- `diff: ""` with no changes and `truncated: false`; `truncated` is true only
  when the cap was exceeded.
- The artifact name is `<step.id>.repo`; step IDs are unique. `defineWorkflow`
  reserves every capturing step's `<id>.repo` name: no `produces.name` may equal
  any reserved name (including its own step), and `workflow.output` may refer to
  them.
- `capture` is rejected on steps inside a `parallel` node. Inside a loop it
  captures after that step each iteration; the artifact is overwritten and the
  last executed capture wins (documented; place it last and do not skip it).
- `RepoState` is exported from the package.

## 5. Safe Capture

Preconditions (fail closed):

- The run directory itself is the repository root: `<dir>/.git` exists, is a
  **directory** (not a file/`gitdir:` link), and realpaths to itself. If not,
  `REPO_STATE_FAILED`. No parent-directory discovery, no linked worktrees.
- `.git/info/attributes` must be absent or empty. Any local config matching
  `^(filter\.|core\.worktree|core\.attributesFile|include\.|includeIf\.)` fails
  capture. A hostile worktree cannot install a clean/smudge filter or redirect
  the worktree.
- The repository is not bare (`core.bare=false` and a worktree exists).

Environment: start from `PATH`, `LANG`/`LC_*` and `TMPDIR` only; drop every
inherited `GIT_*`, `SSH_*`, proxy and credential variable. Then:

- `GIT_DIR=<dir>/.git`, `GIT_WORK_TREE=<dir>`,
  `GIT_CEILING_DIRECTORIES=<parent of dir>`, `GIT_ATTR_SOURCE=<empty tree-ish>`,
  `GIT_ATTR_NOSYSTEM=1`;
- `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_SYSTEM=/dev/null`,
  `GIT_CONFIG_NOSYSTEM=1`, `GIT_PAGER=cat`, `GIT_OPTIONAL_LOCKS=0`,
  `GIT_TERMINAL_PROMPT=0`;
- `GIT_CONFIG_COUNT` with `safe.directory=<resolved repo root>`,
  `core.worktree=<dir>`, `core.hooksPath=/dev/null`, `core.fsmonitor=false`,
  `credential.helper=`, `core.attributesFile=/dev/null`,
  `status.showUntrackedFiles=normal`, `diff.ignoreSubmodules=none`.

Commands (spawn, no shell, stdin ignored, stderr capped, 5 s each):

1. `git rev-parse --verify --quiet HEAD` — unborn is an expected exit 1, any
   other failure is `REPO_STATE_FAILED`.
2. `git status --porcelain=v1 -z --untracked-files=normal
   --ignore-submodules=none` — always; cap 4 MiB (configurable
   `statusLimitBytes`), exceeding fails.
3. `git ls-files --others` (no exclude standard) to list every untracked file,
   independent of `.git/info/exclude` or `status.showUntrackedFiles`.
4. `git ls-files -v` — if any entry is lowercased (assume-unchanged) or tagged
   `S` (skip-worktree), fail capture: the index is hiding work.
5. `git rev-parse HEAD` / `HEAD^{tree}` if requested and born.
6. `git diff --no-color --no-ext-diff --no-textconv HEAD` (or the empty tree
   `4b825dc642cb6eb9a060e54bf8d69288fbee4904`) if requested. Stream stdout;
   stop and kill at 1 MiB, resolve with `truncated: true` (the kill is expected,
   not a failure).
7. Render `status` from the NUL records (renames consume both paths;
   `changedFiles` is the union of status paths and `ls-files --others`).

Failure: not a repo/root, hostile config/attributes, hidden index flags, Git
missing, status cap exceeded, non-zero exit other than an unborn HEAD, or a
timeout → `REPO_STATE_FAILED` and no artifact. `captureRepoState` accepts the
run `AbortSignal`; abort rejects (mapped to the run's abort path by the caller).

## 6. Public API

- `StepDescriptor.capture?: RepoCapture[] | "all"`.
- `RepoState`, `RepoCapture` exported with JSDoc.
- `Foundry.mode: "embedded" | "client" | "isolated"` (read-only).
- `WorkflowEvent` gains
  `{ type: "artifact.captured"; workflowID; stepID; artifact: { name; value }; loopID?; iteration? }`
  (no `parallelID`: capture is rejected in parallel).
- `FoundryErrorCode` gains `REPO_STATE_FAILED`.
- `defineWorkflow` validates capture, reserves repo artifact names, and rejects
  capture in parallel. `streamWorkflow` validates a raw descriptor at entry so a
  caller cannot bypass these rules.

## 7. Mode Support

- **Embedded**: host directory local; works.
- **Isolated**: the harness runs Git on the host workspace; works, and never
  inside the container.
- **Client**: capture fails with `INVALID_DESCRIPTOR` before the step's
  `step.started` (the server's filesystem may differ from the host's). Checked
  through `Foundry.mode`.

## 8. Security and Residual Risks

- Capture runs **on the host** in isolated mode. The hostile-worktree vectors
  above (clean/smudge filters, external diff, textconv, hooks, fsmonitor,
  includes, index flags, excludes, repo redirection) are rejected rather than
  trusted: no attributes, no filter/worktree/include config, explicit
  GIT_DIR/WORK_TREE, repo root == run directory, index-flag detection, and
  untracked enumeration that ignores excludes.
- Diffs and status can still contain secrets from tracked files and paths.
  Artifacts live in memory and the workflow result; they are sensitive.
- Remaining limits: a repository can be expensive to scan (5 s caps), and a
  malicious `.git` object database can make Git produce surprising output. This
  is best-effort integrity with fail-closed checks, not a cryptographic
  attestation; document it in the threat model.
- No commit creation; HEAD/tree describe the last commit, `dirty`/`diff` the
  working tree.

## 9. Testing

- Unit (temp repos, host Git in setup): non-repo/non-root/subdirectory/parent-repo
  failure; linked-worktree `.git` file; local `filter.*`, `core.worktree`,
  `include.*`, `.git/info/attributes` markers must not run and fail capture;
  assume-unchanged/skip-worktree flags fail; `.git/info/exclude` and
  `status.showUntrackedFiles=no` cannot hide untracked files; hostile textconv
  and clean-filter commands never execute; inherited `GIT_DIR`/`GIT_WORK_TREE`
  ignored; unborn `diff`/`all`; clean/modified/staged/untracked/rename/binary;
  diff truncation at the cap (including UTF-8 boundary) resolves;
  status-cap/timeout failures; `safe.directory` for the repo root.
- Workflow: mode fakes; capture artifact/consumes/output/event order; no capture
  none; collision (self and cross-step), invalid capture, parallel rejection;
  client rejection before `step.started`; capture failure → `step.failed`
  `REPO_STATE_FAILED`; loop overwrite; raw descriptor validation.
- Gated isolated: seed a committed tracked file, have the scripted write modify
  it, capture `all`; assert dirty, changed file, diff contains the change,
  artifact in the result, and `Foundry.mode === "isolated"`.
- Docs and threat model.

## 10. Phasing

1. Capture module + hardened safe Git runner (+ error code) and unit tests.
2. `Foundry.mode`, workflow validation/event/artifact/error/loop/parallel/client
   rules and tests.
3. Gated isolated test + docs/threat model/roadmap/follow-ups.

## 11. Decisions

- Explicit opt-in; state only, no commits.
- Repository root must equal the run directory; no subdirectory/parent/linked
  worktrees in phase 1.
- Hostile Git metadata fails capture instead of being trusted.
- `status`/`changedFiles` always present; `"status"` is a readability alias.
- Diff truncates; status does not.
