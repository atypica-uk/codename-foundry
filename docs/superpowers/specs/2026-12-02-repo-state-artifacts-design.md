# Repo-State Artifacts — Design

**Date:** 2026-12-02
**Status:** Proposed
**Roadmap item:** H9
**Source:** issue #28 lesson 5

---

## 1. Intent

Workflow artifacts are text. A reviewer reads the engineer's reply, not what
actually changed in the repository. This design lets a step capture its
repository state — HEAD, tree hash, status and diff — as a structured artifact
that later steps can consume and verify.

The harness captures the state; the agent does not certify its own changes.

## 2. Goals

- Opt-in per step: `StepDescriptor.capture?: RepoCapture[] | "all"`.
- After a successful step, the harness runs safe read-only Git commands in the
  run directory and stores one artifact named `<step.id>.repo`.
- `RepoState` carries `head`, `tree`, `dirty`, `status`, `changedFiles`, `diff`
  (truncated when large) as requested.
- A new `artifact.captured` event exposes the state on the stream.
- Capture failures fail the step with `REPO_STATE_FAILED` (fail closed), never a
  stale or partial object.
- No capture unless requested; no commit creation.

## 3. Non-Goals

- Creating, amending, squashing or fixing commits (the lesson's later harness
  behaviour; a separate item).
- Working-tree hashing via index mutation (`git write-tree`, `git add`).
- Content of untracked files (they are listed, not included in the diff).
- Remote/client repositories without a shared filesystem (documented
  unsupported; use embedded/isolated with a host-visible directory).
- Per-file diff limits, binary rendering, or Git LFS handling beyond Git's own
  output.
- Automatic capture on every step.

## 4. Shape

```ts
type RepoCapture = "head" | "tree" | "status" | "diff";

interface RepoState {
  head?: string;          // git rev-parse HEAD (omitted in an unborn repo)
  tree?: string;          // git rev-parse HEAD^{tree}
  dirty: boolean;         // status has entries
  status?: string;        // porcelain v1, human-readable lines
  changedFiles: string[]; // paths from status (renames both paths)
  diff?: string;          // changes vs HEAD (or the empty tree), capped
  truncated?: boolean;    // diff hit the cap
}
```

- `capture: "all"` = all four fields. An array must be non-empty, known and
  duplicate-free.
- `status`, `dirty` and `changedFiles` are always computed (cheap) so a diff-only
  capture still names changed files; `head`/`tree`/`diff` are included only when
  requested.
- An **unborn repository** (no HEAD) omits `head`/`tree` and diffs against the
  empty tree, so `capture: "all"` still works on a fresh `git init`.
- The artifact name is `<step.id>.repo`; step IDs are unique in a workflow.
  `defineWorkflow` rejects a workflow where a step's `produces.name` collides
  with any `<id>.repo` when that step has capture enabled.
- `capture` is rejected on steps inside a `parallel` node (branches share one
  worktree, so the state would be racy). Inside a loop it captures after each
  iteration; the artifact is overwritten and the final iteration wins
  (documented).
- `RepoState` is exported from the package.

## 5. Capture Behaviour

After a step's output is parsed and before `step.completed`:

1. Resolve the directory: `input.directory ?? process.cwd()`.
2. Build a **scrubbed environment**: start from `PATH`, `LANG`/`LC_*`, `TMPDIR`
   and the safe Git keys; drop every inherited `GIT_*`, `SSH_*`, proxy and
   credential variable. Set `GIT_CONFIG_GLOBAL=/dev/null`,
   `GIT_CONFIG_SYSTEM=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_PAGER=cat`,
   `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0`, and `GIT_CONFIG_COUNT` with
   `safe.directory=<cwd>`, `core.hooksPath=/dev/null`, `core.fsmonitor=false`,
   `credential.helper=`.
3. Run with `spawn("git", args, { cwd, env })` and no shell:
   - `git status --porcelain=v1 -z` (always; capped at 4 MiB, exceeding it fails
     the step rather than truncating a status that would be misleading);
   - `git rev-parse --verify HEAD`, `HEAD^{tree}` (if head/tree requested; an
     unborn repo omits them);
   - `git diff --no-color --no-ext-diff --no-textconv HEAD` (or the empty tree
     `4b825dc642cb6eb9a060e54bf8d69288fbee4904` when unborn) for diff capture.
     Stream stdout and stop at 1 MiB, killing the child; set `truncated: true`.
4. Store `artifacts["<step.id>.repo"] = state`, emit
   `artifact.captured { workflowID, stepID, artifact: { name, value }, ...tags }`,
   then emit `step.completed` for the step's own artifact.

`--no-textconv` and `--no-ext-diff` are required: repository-local
`.gitattributes`/config can otherwise make a hostile worktree execute a host
command during `git diff`. Read-only commands only; no shell; 5 s per command.

Failure: not a Git repository, Git missing, a command exits non-zero (other than
an unborn HEAD), the status cap is exceeded, or a timeout expires → the step
fails with `REPO_STATE_FAILED` and no artifact. A truncated diff is not a
failure.

## 6. Public API

- `StepDescriptor.capture?: RepoCapture[] | "all"`.
- `RepoState`, `RepoCapture` exported; JSDoc on both.
- `Foundry.mode: "embedded" | "client" | "isolated"` (read-only runtime mode),
  so workflow capture can reject client mode instead of reading the wrong host
  path.
- `WorkflowEvent` gains
  `{ type: "artifact.captured"; workflowID; stepID; artifact: { name; value }; loopID?; iteration?; parallelID? }`.
- `FoundryErrorCode` gains `REPO_STATE_FAILED` (runtime/environment kind).
- `defineWorkflow` validates capture, rejects capture in parallel branches, and
  rejects artifact-name collisions.

## 7. Mode Support

- **Embedded**: the host directory is local; works.
- **Isolated**: the harness runs Git on the host workspace (the same directory
  mounted into the agent); works, and does not run Git inside the container.
- **Client**: the directory may be the server's, not the host's. A step with
  `capture` in client mode fails with `INVALID_DESCRIPTOR` (shared filesystem
  unsupported), rather than silently capturing the host's unrelated directory.
  This is checked through `Foundry.mode` before the step runs.

## 8. Security

- Diffs and status can contain secrets (`.env` values in tracked files, paths,
  commit metadata). Artifacts live in memory and the workflow result; the
  threat model gains a note that repo-state artifacts are sensitive.
- Git runs read-only with hooks, fsmonitor, external diff, textconv, includes
  and credential helpers disabled, a scrubbed environment and no shell. A
  hostile `.gitattributes`/local config cannot execute code through textconv;
  capture still reads repository content.
- A hostile repository can make Git slow; the 5 s per-command timeout bounds it.
- `safe.directory=<cwd>` lets the host read a workspace written by the container
  user while still not trusting other repositories.

## 9. Testing

- Unit (temp repos): empty/unborn repo (`capture:"all"` works, no head/tree,
  empty-tree diff), committed clean, modified tracked, staged changes, untracked
  files listed, rename paths, binary diff text, diff truncation flag,
  status-cap failure, non-repo failure, timeout/failure mapping, scrubbed
  `GIT_*` env, `--no-textconv`/`--no-ext-diff` (a hostile `.gitattributes`
  textconv command must not run), safe.directory in an ownership-mismatch
  fixture.
- Workflow (fake Foundry): capture requested → artifact and downstream
  `consumes`; event order (`artifact.captured` before `step.completed`); no
  capture → none; invalid capture/collision/parallel capture rejected;
  capture failure → `step.failed` `REPO_STATE_FAILED`; loop tags and
  last-iteration overwrite; client mode rejects capture before the step.
- `Foundry.mode` tests for all three modes.
- Gated isolated: after a write, capture `all`, assert dirty, changed file, diff
  contains the change, and the artifact is in the result.
- Docs and threat model.

## 10. Phasing

1. Repo capture module + scrubbed safe Git runner (spawn, caps, textconv/exit
   semantics) + unit tests.
2. `Foundry.mode`, workflow API/validation/event/artifact/error, loop/parallel
   rules + tests.
3. Gated isolated test + docs/threat model/roadmap/follow-ups.

## 11. Decisions

- Explicit opt-in, per step; state only, no commits.
- HEAD/tree describe the last commit; `dirty`/`diff` describe uncommitted work.
- `status`/`changedFiles` always included; diff capped rather than failing.
- Capture failure fails the step; client mode needs a host-visible directory.
