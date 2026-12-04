# Harness-Run Command Gate — Design

**Date:** 2026-12-04
**Status:** Proposed
**Roadmap item:** H8a
**Source:** issue #28 lesson 4

---

## 1. Intent

The harness should verify, not trust the agent's account of verification.
Today a workflow can only run agent steps; a test or lint command is something
the agent runs and reports, so "tests pass" is a claim, not a fact.

This design adds a **command node** the harness executes itself. It runs once,
records the command, exit code, output and duration as an artifact, and either
fails the workflow or lets a repair loop consume the result. Verify/refute
steps are H8b and are out of scope here.

## 2. Goals

- A `type: "command"` workflow node: `command`, `args`, relative `cwd`,
  `timeoutMs`, `produces`, `failOnError`, `when`.
- The harness executes it: embedded on the host, isolated **inside the agent
  container** (never the host), client rejected.
- A structured `CommandResult` artifact (exit code, signal, timed-out flag,
  stdout/stderr with truncation flags, duration).
- `failOnError` defaults to true (non-zero/timeout fails the workflow with
  `COMMAND_FAILED`); false stores the result and continues, so a loop can
  inspect it and run a repair step.
- Command nodes work at the top level and inside loops; they are rejected in a
  `parallel` group in phase 1.
- Output and time are bounded; no shell; the cwd is confined to the run
  directory.

## 3. Non-Goals

- Verify/refute step types (H8b).
- Running commands in `client` mode; the workspace may be remote and there is
  no command API on the server.
- A shell (`sh -c`); commands use `command` + `args`. Authors can invoke a
  shell explicitly if they need one.
- Streaming command output into the workflow event stream; the result is
  recorded once at completion. (A future event could stream lines.)
- Parallel command gates; a command may mutate the workspace, so phase 1 keeps
  them sequential and outside `parallel`.
- Counting command time or cost against model budgets; `timeoutMs` is the
  bound.
- Environment overrides, secret injection, or a custom user; embedded inherits
  the caller's environment, isolated uses the container's.
- Persisting command logs beyond the artifact (no log files).

## 4. Approaches

1. **A harness-run `command` node with a structured result (chosen).** The
   workflow declares it; the runtime executes it in the mode's trust domain;
   `failOnError` decides whether it gates or feeds a repair loop.
2. **A special agent step that runs the command through a tool.** Rejected: the
   agent still executes it, which is the problem.
3. **A post-step verification callback on every step.** Rejected: less
   composable, hidden in code, and cannot be looped over as an artifact.

## 5. Shape

```ts
interface CommandDescriptor {
  type: "command";
  id: string;
  command: string;
  args?: string[];
  cwd?: string;          // relative to the run directory; default "."
  timeoutMs?: number;    // default 300_000, max 1_800_000
  produces: ArtifactSpec;
  failOnError?: boolean; // default true
  when?: (ctx: WorkflowContext) => boolean;
}

interface CommandResult {
  command: string;
  args: string[];
  cwd: string;           // the relative cwd, not a host path
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  truncated: { stdout: boolean; stderr: boolean };
  durationMs: number;
}
```

- `WorkflowNode` gains `CommandDescriptor`; `StepDescriptor` is unchanged.
- The artifact is the full `CommandResult`, stored under `produces.name`.
  `produces.schema` is validation-only: it may not strip or transform fields
  (a `z.object({...})` that omits `exitCode` is rejected). A mismatch is
  `ARTIFACT_VALIDATION_FAILED` and is fatal, independent of `failOnError`.
- Command nodes can appear at the top level and in `loop.steps`; they are
  rejected in `parallel.steps` (phase 1).
- `when` runs with the workflow context; false yields `command.skipped` with no
  artifact.
- `workflow.output` may reference the command artifact; the default output
  uses the last node's `produces.name`.

## 6. Execution

### Seam

`Foundry.runCommand(input: CommandInput): Promise<CommandResult>` with
`{ command, args?, directory?, cwd?, timeoutMs?, signal? }`. It validates and
routes by mode:

- **Embedded:** `spawn` on the host in `realpath(directory)/cwd`, no shell,
  caller environment, `detached` process group, kill the group on timeout.
- **Isolated:** resolve the host run directory and relative cwd, map to the
  container path, and call `Executor.exec` (new method). The container runtime
  runs `docker exec -w <container cwd> <agent container> <command> <args>`; the
  host never executes the command. The agent cannot invoke this path (it has no
  container runtime access; the control token is not involved). A
  command-only workflow starts only the container set/executor, not the full
  host/control client, so model readiness cannot block a pure test gate. The
  workflow directory must map inside the workspace; otherwise
  `INVALID_DESCRIPTOR`.
- **Client:** `streamWorkflow` rejects a command workflow at entry, before
  `workflow.started`, with `INVALID_DESCRIPTOR` ("command gates require
  embedded or isolated mode"). `when` cannot mask an unsupported mode.

`Executor.exec(input): Promise<CommandResult>` is added to the executor
interface and implemented by the container set with the container name/CLI. It
uses its own `spawn`/capture path, not the existing `ContainerRunner`, because
that runner has a fixed 60 s timeout and a failing 16 MiB `maxBuffer`; commands
need a per-call timeout up to 30 minutes and non-failing 1 MiB truncation. The
container set gains an injectable exec seam for tests.

Timeouts kill the host-side `docker exec` process; the in-container process may
outlive it until the container is torn down. That is documented as a soft
bound (the container is the hard stop).

A spawn or container-CLI failure (ENOENT, daemon unavailable, exec failed to
launch) throws `COMMAND_FAILED`. There is no `CommandResult`, so this is always
fatal and `failOnError` does not apply. `failOnError` only chooses between
failing and continuing for a command that ran and returned a result
(non-zero or timed out).

### Bounds and environment

- `timeoutMs` default 5 minutes, max 30 minutes. On expiry, `timedOut: true`,
  `exitCode: null`, and the process group is killed (embedded) or the exec is
  killed (isolated).
- stdout/stderr are captured up to 1 MiB each, then the stream is truncated and
  the flag is set. Truncation is not a failure.
- `cwd` must be relative, must not escape the run directory after realpath, and
  must exist. Absolute paths, `..`, and symlink escapes are rejected before
  execution.
- No shell: `spawn`/exec receives the command and args separately. Embedded
  inherits the caller's environment; isolated uses the container's. There are no
  env overrides in phase 1.
- `signal` aborts the command (if not yet finished) and rejects with an
  `AbortError`, distinct from `COMMAND_FAILED`.

## 7. Workflow Integration

- `defineWorkflow` validates the node: unique `id`, non-empty `command`, string
  `args`, relative/confined `cwd`, bounded `timeoutMs`, `produces.name`,
  boolean `failOnError`, function `when`; it rejects `agent`/`prompt`/
  `capabilities`/`budget`/`capture` fields and command nodes inside `parallel`.
- `streamWorkflow` dispatches command nodes before agent steps. It evaluates
  `when`, calls `foundry.runCommand`, stores the artifact, and emits events:
  - `command.started { workflowID, commandID, loopID?, iteration? }`
  - `command.completed { workflowID, commandID, artifact, failed, loopID?, iteration? }`
    (`failed` is true for a non-zero/timeout result when `failOnError` is false)
  - `command.failed { workflowID, commandID, error, loopID?, iteration? }`
  - `command.skipped { workflowID, commandID, loopID?, iteration? }`
- `failOnError: true`: a non-zero exit or timeout → `command.failed` with
  `WorkflowError` `COMMAND_FAILED` (kind `environment`, retryable false) and
  `details: { result }`; the workflow fails.
- `failOnError: false`: the result is stored, `command.completed` is emitted
  with `failed: true` when non-zero or timed out, and the workflow continues.
  This is the repair-loop shape: `until: artifacts.test.exitCode === 0`, repair
  step `when: artifacts.test.exitCode !== 0`.
- A spawn/CLI failure is always `COMMAND_FAILED` and fatal; a descriptor or cwd
  problem is `INVALID_DESCRIPTOR` and fatal; a schema mismatch is
  `ARTIFACT_VALIDATION_FAILED` and fatal. `failOnError` never covers these.
- An abort (`AbortError` from `runCommand`) mirrors an aborted agent run: no
  `command.aborted` event is added, `command.started` may already be emitted,
  the loop records `converged: false`, and `streamWorkflow` emits
  `workflow.completed` with status `"aborted"`.
- Commands do not contribute to `RunUsage` or budgets; their `timeoutMs` is the
  bound. The workflow's wall-clock duration still includes them in the event
  timeline.
- Loops recompute `when` each iteration; the latest command artifact wins.

## 8. Security

- The command is **trusted workflow configuration**, not agent input. In
  embedded mode it runs on the host with the caller's privileges; in isolated
  mode it runs inside the jail and cannot reach host paths outside the
  container's mounts. `npm test` and similar repo scripts therefore execute in
  the same trust domain as the mode, which is the point: isolated is the safe
  mode for untrusted repositories.
- The isolated path uses the container runtime from the host, not the control
  socket. The agent can read the control token, so a command endpoint on that
  socket would let it bypass `allowShell` and the tool allowlist; `docker exec`
  from the host avoids that.
- The cwd is confined to the run directory; no shell; output/time budgets. A
  command can still mutate the workspace, print secrets, or run forever up to
  the timeout; that is inherent in running tests.
- The command's stdout/stderr can contain secrets; artifacts are sensitive like
  repo-state artifacts.

## 9. Testing

- Types/validation: every field, invalid/unknown, cwd traversal/symlink/absolute,
  timeout bounds, command in parallel rejected, command in a loop accepted,
  `when` false skips, `produces` schema validation is validation-only (the
  stored artifact is the full result), client mode rejected at workflow entry
  before `workflow.started`.
- Execution (embedded, fake/spawn): success, non-zero, spawn error (always
  fatal), timeout, output truncation, cwd resolution, no shell (a command with
  spaces stays one argument), abort (workflow aborted, not `COMMAND_FAILED`).
- Isolated (fake executor/container runner): `Executor.exec` receives the
  container path and `docker exec` arguments; the host never spawns the command;
  output/timeout mapping; missing executor/closed.
- Workflow: success artifact, `failOnError` true/false, event ordering/tags,
  loop repair pattern, `workflow.output`, skipped, artifact collision,
  `ARTIFACT_VALIDATION_FAILED`.
- Gated isolated: run `node -e` in the container and assert stdout/exit; a
  non-zero command fails with `failOnError` true and continues with false; a
  loop with a repair step; teardown.
- Docs and threat model.

## 10. Phasing

1. `CommandResult`/`CommandDescriptor` types and validation; embedded
   `Foundry.runCommand`; execution/caps/abort; tests.
2. Isolated `Executor.exec` and container routing; tests.
3. Workflow node/events/artifact/failure integration; tests.
4. Gated isolated test, guides, threat model, roadmap.

## 11. Decisions

- A harness-run command node, not an agent step.
- Isolated execution via the container runtime from the host, never the control
  socket and never the host shell.
- `failOnError` defaults to true; false feeds a repair loop.
- Commands are sequential and not allowed in `parallel` in phase 1.
- No shell, no env overrides, bounded output/time, cwd confined.
- Command time is not model usage and does not consume budgets.
- Client mode rejects command gates at workflow entry; `when` cannot mask it.
- A spawn failure is always fatal; `failOnError` only covers a returned result.
- Command schemas are validation-only; the artifact is the full `CommandResult`.
- A command-only isolated workflow starts the executor, not the full host.
