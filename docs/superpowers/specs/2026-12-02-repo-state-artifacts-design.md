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
  changedFiles: string[]; // status paths plus untracked files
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
- `RepoState` and `RepoCapture` are exported from the package. The host-side
  types and validation live in `src/runtime/repoState.ts`; the container module
  (`isolated/src/repoCapture.ts`) is structurally compatible and validated by
  the host client.

## 5. Capture Behaviour

Capture runs **inside the agent container**, over the authenticated control
socket. The host sends the container path of the run directory and the capture
selection; it never runs Git itself.

Precondition: `git rev-parse --show-toplevel` resolves to the realpath of the
run directory. Otherwise `REPO_STATE_FAILED` (no subdirectory or parent-repo
capture in phase 1).

Always (in the container, `cwd` = run directory):

1. `git status --porcelain=v1 -z --untracked-files=normal --ignore-submodules=none`
   (cap 4 MiB; exceeding it fails).
2. `git ls-files --others --exclude-standard -z` (cap 4 MiB; exceeding it
   fails). NUL-separated so filenames containing newlines are unambiguous.
3. Render `status` from the NUL records (renames consume both paths);
   `changedFiles` is the union of status paths and untracked files; `dirty` is
   non-empty.
4. `git rev-parse --verify --quiet HEAD` **always** — this detects an unborn
   repository for both `head`/`tree` and `diff`. Exit 1 means unborn; any other
   failure fails. If born and requested: `HEAD` and `HEAD^{tree}`.
5. If `diff` requested: `git diff --no-color --no-ext-diff --no-textconv HEAD`
   (or the empty tree when unborn). Stream stdout, stop and kill at 1 MiB,
   resolve with `truncated: true`; the kill is expected, not a failure.

Git invocation: `spawn` (no shell), stdin ignored, stderr capped at 64 KiB,
each command `min(5 s, remaining budget)`. One capture has a total `captureTimeoutMs`
(default 15 s) covering every command; the control client and server use a
deadline derived from it (see §6). Environment and config are fixed for
predictability:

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
already executes; it cannot reach a host path beyond the container's explicit
mounts. The fixed config keeps capture predictable rather than being a host
boundary.

Failure: not a repository / root mismatch, Git missing, status or untracked cap
exceeded, non-zero exit other than an unborn HEAD, or the total timeout → a
`REPO_STATE_FAILED` error and no partial artifact. Capture accepts the run
`AbortSignal`; abort rejects distinctly and maps to the run's abort path, not to
a capture failure.

## 6. Public API

- `StepDescriptor.capture?: RepoCapture[] | "all"`.
- `RunInput.capture?: RepoCapture[] | "all"` and `RunResult.repo?: RepoState`
  (isolated mode only).
- `RepoState`, `RepoCapture` exported with JSDoc from `src/runtime/repoState.ts`.
- `Foundry.mode: "embedded" | "client" | "isolated"` (read-only).
- `WorkflowEvent` gains
  `{ type: "artifact.captured"; workflowID; stepID; artifact: { name; value }; loopID?; iteration? }`
  (no `parallelID`: capture is rejected in parallel).
- `FoundryErrorCode` gains `REPO_STATE_FAILED`.
- `defineWorkflow` validates capture, reserves repo artifact names, and rejects
  capture in parallel. `streamWorkflow` re-validates a raw descriptor at entry.
- `ControlClientOptions` gains `captureTimeoutMs` (default 15 s), passed by the
  runtime.
- The control protocol gains `POST /repo-state` with body
  `{ directory: string; capture: RepoCapture[] | "all" }`, returning a
  `RepoState`; success 200, validation errors 400, auth 401, capture failure 500
  as `{ error: string }`. `directory` must be an absolute path whose realpath
  is contained in the configurable `workspaceRoot` (default `/workspace`). The
  host client caps the response at 16 MiB and validates the `RepoState` shape
  before returning it; any transport, auth, timeout, shape or status failure is
  reported as `REPO_STATE_FAILED`.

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

- The host never runs Git on the agent's worktree, so repository config,
  attributes, hooks, filters, `commondir`, alternates and local includes cannot
  execute on or read from the host beyond the container's explicit mounts.
  Inside the jail, repository-selected filters/hooks may still execute and write
  exactly as the agent can; the endpoint runs a fixed set of read-only commands,
  not a sandboxed Git.
- The host treats the container response as untrusted: it caps the bytes and
  validates the `RepoState` shape.
- Diffs and status can contain secrets from tracked files and paths. Artifacts
  live in memory and in the workflow result; they are sensitive.
- Capture is **best-effort, not tamper-evident**: the agent owns the workspace
  and can rewrite history, hide changes (including via `.gitignore` or
  `.git/info/exclude`), set index flags, or alter Git's output inside the jail.
  It can also read the control token and call the endpoint itself; the endpoint
  runs a fixed read-only capture in the workspace.
- Cost is bounded by per-command and total capture timeouts plus status,
  untracked-list and diff caps.

## 9. Testing

- Container module (real Git fixtures): non-repo/root mismatch; clean committed,
  modified tracked, staged, untracked listed and not in diff, rename (status and
  changedFiles), filename with a newline, binary diff text; unborn `diff`/`all`
  for SHA-1 and SHA-256 (no head/tree, empty-tree diff); diff truncation at the
  cap (including a UTF-8 boundary) resolves; status/untracked-cap/timeout/
  non-zero failures; fixed config and scrubbed `GIT_*`; abort.
- Control endpoint: auth required; unknown routes; malformed body; `directory`
  outside `workspaceRoot`, traversal, symlink escape; invalid capture; success
  round-trip; response-shape validation and response-size cap; error mapping to
  `REPO_STATE_FAILED`; slow capture under the deadline; client abort/timeout.
- Runtime: `RunInput.capture` isolated-only; capture after a successful attempt;
  `RunResult.repo`; failure → `run.failed` `REPO_STATE_FAILED`; abort skips
  capture and is not a capture failure; retry captures only the successful
  attempt; no capture by default (zero control calls).
- Workflow: mode fakes; artifact/consumes/output; event order; no capture;
  invalid capture; self/cross-step collisions; parallel rejection (defined and
  raw); embedded/client rejection before `step.started`; capture failure →
  `step.failed` `REPO_STATE_FAILED`; loop overwrite and final-iteration skip;
  capture does not alter the step's own artifact; reserved-name ordering.
- Gated isolated: seed a committed tracked file, have the scripted write modify
  it, capture `all`; assert `dirty`, changed file, diff contains the change,
  `RunResult.repo` and the `<id>.repo` artifact, and normal teardown.
- Docs and threat model.

## 10. Phasing

1. Host `src/runtime/repoState.ts` (types, validation, response validator) and
   container `isolated/src/repoCapture.ts` + tests.
2. Control endpoint (`workspaceRoot`, capture deadline, response cap) + host
   client + Dockerfile/image copies + fakes updated.
3. `RunInput.capture`/`RunResult.repo`, `Foundry.mode`, isolated wiring and
   fakes updated.
4. Workflow API/validation/event/artifact/error + tests.
5. Gated isolated test + docs/threat model/roadmap/follow-ups.

## 11. Decisions

- Explicit opt-in; state only, no commits.
- Isolated mode only in phase 1; host-side capture is rejected rather than
  attempted without a sandbox.
- Repository root must equal the run directory.
- `status`/`changedFiles` always present; `"status"` is a readability alias.
- Diff truncates; status and untracked lists do not.
- Capture is best-effort and not tamper-evident; it is never a host boundary.
