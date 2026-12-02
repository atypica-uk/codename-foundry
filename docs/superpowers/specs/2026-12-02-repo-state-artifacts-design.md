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

The harness captures the state; the model does not describe it. This is a
convenience for review and downstream steps, **not a security control**: the
agent owns the workspace and can rewrite history or make capture output lie.
What capture must never do is let the agent reach the host.

## 2. Goals

- Opt-in per step: `StepDescriptor.capture?: RepoCapture[] | "all"`.
- After a successful isolated step, capture the repository state in the same
  container the agent just wrote to, and store one artifact `<step.id>.repo`.
- `RepoState` carries `head`, `tree`, `dirty`, `status`, `changedFiles`, `diff`
  (truncated when large).
- A new `artifact.captured` event exposes the state on the stream.
- Capture failures fail the step with `REPO_STATE_FAILED`, never a stale or
  partial object.
- No capture unless requested; no commit creation.

## 3. Non-Goals

- Creating, amending, squashing or fixing commits.
- Working-tree hashing via index mutation (`git write-tree`, `git add`).
- Content of untracked files (they are listed; their content is not in `diff`).
- Repositories whose root is not the run directory (subdirectory runs, parent
  discovery); capture fails closed.
- **Embedded and client mode.** Running Git on the host against an
  agent-written worktree is host code execution and host file disclosure
  (repository config can define filters, hooks and includes; metadata can
  redirect Git to another repository). Capture therefore runs only inside the
  isolation jail, and embedded/client capture is rejected. A later item may add
  a host-side implementation with its own sandboxing.
- Automatic capture on every step.

## 4. Shape

```ts
type RepoCapture = "head" | "tree" | "status" | "diff";

interface RepoState {
  head?: string;          // git rev-parse HEAD (omitted in an unborn repo)
  tree?: string;          // git rev-parse HEAD^{tree}
  dirty: boolean;         // status entries or untracked files exist
  status?: string;        // rendered porcelain v1 lines
  changedFiles: string[]; // status paths plus all untracked files
  diff?: string;          // changes vs HEAD (or the empty tree), capped
  truncated?: boolean;    // diff exceeded the cap
}
```

- `capture: "all"` = all four. An array must be non-empty, known and unique.
- `changedFiles`, `dirty` and `status` are always computed and always present;
  `"status"` is accepted for readability but does not change the artifact.
  `head`/`tree`/`diff` are included only when requested (or via `"all"`).
- An **unborn repository** (no HEAD) omits `head`/`tree` and diffs against the
  empty tree, so `capture: "all"` works on a fresh `git init`. The empty tree is
  computed with `git hash-object -t tree --stdin` so SHA-1 and SHA-256 repos
  both work.
- `diff: ""` when there are no changes; `truncated: true` only when the cap was
  exceeded.
- Status paths are relative to the run directory.
- The artifact name is `<step.id>.repo`; step IDs are unique. `defineWorkflow`
  reserves every capturing step's `<id>.repo` name: no `produces.name` may equal
  any reserved name (including its own step), a reserved name becomes available
  to `consumes` only after its producing step, and `workflow.output` may refer
  to it.
- `capture` is rejected on steps inside a `parallel` node. Inside a loop it
  captures after that step each iteration; the artifact is overwritten and the
  last executed capture wins (documented: place it last and do not skip it in
  the final iteration).
- `RepoState` and `RepoCapture` are exported from the package.

## 5. Capture Behaviour

Capture runs **inside the agent container**, over the authenticated control
socket. The host sends the container path of the run directory and the capture
selection; it never runs Git itself.

Precondition: `git rev-parse --show-toplevel` resolves to the realpath of the
run directory. Otherwise `REPO_STATE_FAILED` (no subdirectory or parent-repo
capture in phase 1).

Always (in the container, `cwd` = run directory):

1. `git status --porcelain=v1 -z --untracked-files=normal --ignore-submodules=none`
   (cap 4 MiB, configurable `statusLimitBytes`; exceeding it fails).
2. `git ls-files --others --exclude-standard` — list untracked, non-ignored
   files (cap 4 MiB; exceeding it fails).
3. Render `status` from the NUL records (renames consume both paths);
   `changedFiles` is the union of status paths and untracked files; `dirty` is
   non-empty.
4. If `head`/`tree` requested: `git rev-parse --verify --quiet HEAD` (exit 1 =
   unborn, any other failure fails), then `HEAD`/`HEAD^{tree}`.
5. If `diff` requested: `git diff --no-color --no-ext-diff --no-textconv HEAD`
   (or the empty tree when unborn). Stream stdout, stop and kill at 1 MiB,
   resolve with `truncated: true`; the kill is expected, not a failure.

Git invocation: `spawn` (no shell), stdin ignored, stderr capped, 5 s per
command. Environment and config are fixed for predictability:

- start from `PATH`, `LANG`/`LC_*` and `TMPDIR` only; drop inherited `GIT_*`,
  `SSH_*`, proxy and credential variables;
- `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_SYSTEM=/dev/null`,
  `GIT_CONFIG_NOSYSTEM=1`, `GIT_PAGER=cat`, `GIT_OPTIONAL_LOCKS=0`,
  `GIT_TERMINAL_PROMPT=0`;
- `-c safe.directory=<dir>`, `-c core.hooksPath=/dev/null`,
  `-c core.fsmonitor=false`, `-c credential.helper=`,
  `-c core.fileMode=true`, `-c status.showUntrackedFiles=normal`,
  `-c diff.ignoreSubmodules=none`, `-c core.attributesFile=/dev/null`;
- `--no-ext-diff`, `--no-textconv`, `--no-color`.

Because Git runs in the jail, a hostile filter or hook executes where the agent
already executes; it cannot reach the host. The fixed config keeps capture
predictable rather than being a host boundary.

Failure: not a repository / root mismatch, Git missing, status cap exceeded,
non-zero exit other than an unborn HEAD, or a timeout → `REPO_STATE_FAILED` and
no artifact. Capture accepts the run `AbortSignal`; abort rejects and maps to the
run's abort path.

## 6. Public API

- `StepDescriptor.capture?: RepoCapture[] | "all"`.
- `RunInput.capture?: RepoCapture[] | "all"` and `RunResult.repo?: RepoState`
  (isolated mode only).
- `RepoState`, `RepoCapture` exported with JSDoc.
- `Foundry.mode: "embedded" | "client" | "isolated"` (read-only).
- `WorkflowEvent` gains
  `{ type: "artifact.captured"; workflowID; stepID; artifact: { name; value }; loopID?; iteration? }`
  (no `parallelID`: capture is rejected in parallel).
- `FoundryErrorCode` gains `REPO_STATE_FAILED`.
- `defineWorkflow` validates capture, reserves repo artifact names, and rejects
  capture in parallel. `streamWorkflow` re-validates a raw descriptor at entry.
- The control protocol gains `POST /repo-state` with body
  `{ directory: string; capture: RepoCapture[] | "all" }`, returning a
  `RepoState`; `directory` must be an absolute path under `/workspace`.

## 7. Mode Support

- **Isolated**: supported. Git runs inside the agent container; the control
  endpoint is authenticated with the existing control token and confined to
  `/workspace`.
- **Embedded** (default): `INVALID_DESCRIPTOR` when capture is requested. The
  agent runs with the caller's privileges and there is no jail to run Git in.
- **Client**: `INVALID_DESCRIPTOR` when capture is requested; the server's
  filesystem may differ from the host's.

The workflow preflights `Foundry.mode` before `step.started`; the runtime also
rejects `RunInput.capture` in non-isolated modes.

## 8. Security and Residual Risks

- The host never runs Git on the agent's worktree. Malicious repository
  config/attributes/hooks can only execute inside the container, where the
  agent already runs, and cannot read host files outside the workspace.
- Diffs and status can contain secrets from tracked files and paths. Artifacts
  live in memory and in the workflow result; they are sensitive.
- Capture is **best-effort, not tamper-evident**: the agent owns the workspace
  and can rewrite history, hide changes (including via `.gitignore` or
  `.git/info/exclude`), set index flags, or alter Git's output inside the jail.
  It can also read the control token and call the endpoint itself; the endpoint
  only runs read-only Git in the workspace.
- A repository can be expensive to scan; per-command timeouts and output caps
  bound it. The agent can deliberately make capture fail; that fails the step.

## 9. Testing

- Image module (real Git fixtures): non-repo/root mismatch; clean committed,
  modified tracked, staged, untracked listed and not in diff, rename (status and
  changedFiles), binary diff text; unborn `diff`/`all` (no head/tree, empty-tree
  diff for SHA-1 and SHA-256); diff truncation at the cap (including a UTF-8
  boundary) resolves; status-cap/timeout/non-zero failures; fixed config and
  scrubbed `GIT_*`; abort.
- Control endpoint: auth required; unknown routes; malformed body; directory
  outside `/workspace`; capture selection validation; success round-trip;
  error mapping.
- Runtime: `RunInput.capture` isolated-only; capture after a successful
  attempt; `RunResult.repo`; failure → `run.failed` `REPO_STATE_FAILED`; abort
  skips capture; retry captures only the successful attempt; no capture by
  default.
- Workflow: mode fakes; artifact/consumes/output; event order; no capture;
  invalid capture; self/cross-step collisions; parallel rejection (defined and
  raw); client/embedded rejection before `step.started`; capture failure →
  `step.failed` `REPO_STATE_FAILED`; loop overwrite and final-iteration skip;
  capture does not alter the step's own artifact.
- Gated isolated: seed a committed tracked file, have the scripted write modify
  it, capture `all`; assert `dirty`, changed file, diff contains the change,
  `RunResult.repo` and the `<id>.repo` artifact, and cleanup.
- Docs and threat model.

## 10. Phasing

1. Image capture module + tests (fixed Git invocation, shape, caps, unborn,
   truncation, abort).
2. Control endpoint + host client + Dockerfile/image copies + tests.
3. `RunInput.capture`/`RunResult.repo`, isolated wiring, mode rejection; tests.
4. Workflow API/validation/event/artifact/error + tests.
5. Gated isolated test + docs/threat model/roadmap/follow-ups.

## 11. Decisions

- Explicit opt-in; state only, no commits.
- Isolated mode only in phase 1; host-side capture is rejected rather than
  attempted without a sandbox.
- Repository root must equal the run directory.
- `status`/`changedFiles` always present; `"status"` is a readability alias.
- Diff truncates; status does not.
- Capture is best-effort and not tamper-evident; it is never a host boundary.
