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
  container** (never the host), client rejected at workflow entry.
- A structured `CommandResult` artifact (exit code, signal, timed-out flag,
  stdout/stderr with truncation flags, duration).
- `failOnError` defaults to true; **false tolerates a completed non-zero or
  signal-killed result**, not a timeout, abort or launch failure. A repair loop
  can inspect the artifact and run a repair step.
- Command nodes work at the top level and inside loops; they are rejected in a
  `parallel` group in phase 1.
- Output and time are bounded; the cwd is confined; there is no implicit shell.
- Command wall-clock time counts toward the workflow `maxDurationMs`; commands
  contribute no token, cost or turn usage.

## 3. Non-Goals

- Verify/refute step types (H8b).
- Running commands in `client` mode; the workspace may be remote and there is
  no command API on the server.
- An implicit shell (`sh -c`); commands use `command` + `args`. An author may
  invoke a shell explicitly.
- Streaming command output into the workflow event stream; the result is
  recorded once at completion.
- Parallel command gates; a command may mutate the workspace, so phase 1 keeps
  them sequential and outside `parallel`.
- Counting command time or output against model token/cost/turn budgets; the
  workflow wall-clock budget still applies.
- Environment overrides, secret injection, or a custom user; embedded inherits
  the caller's environment, isolated uses the container's.
- Persisting command logs beyond the artifact (no log files).
- A hard guarantee that a timed-out isolated command is stopped without
  tearing down the container; that is the mechanism.

## 4. Approaches

1. **A harness-run `command` node with a structured result (chosen).** The
   workflow declares it; the runtime executes it in the mode's trust domain;
   `failOnError` decides whether a completed failure gates or feeds a repair
   loop.
2. **A special agent step that runs the command through a tool.** Rejected: the
   agent still executes it, which is the problem.
3. **A post-step verification callback on every step.** Rejected: less
   composable, hidden in code, and cannot be looped over as an artifact.

## 5. Shape

```ts
interface CommandInput {
  command: string;
  args?: readonly string[];
  directory: string;     // host run directory (required)
  cwd?: string;          // relative to directory; default "."
  timeoutMs?: number;    // default 300_000, integer 1..1_800_000
  signal?: AbortSignal;
}

interface CommandDescriptor {
  type: "command";
  id: string;
  command: string;
  args?: string[];
  cwd?: string;
  timeoutMs?: number;
  produces: ArtifactSpec;
  failOnError?: boolean;
  when?: (ctx: WorkflowContext) => boolean;
}

interface CommandResult {
  command: string;
  args: string[];
  cwd: string;           // always the relative cwd, never a host/container path
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  truncated: { stdout: boolean; stderr: boolean };
  durationMs: number;
}
```

- `WorkflowNode` gains `CommandDescriptor`; `LoopDescriptor.steps` is
  `Array<StepDescriptor | CommandDescriptor>` (nested loops/parallels stay
  rejected). `ParallelDescriptor.steps` remains agent steps and rejects
  commands.
- The artifact is the full `CommandResult`, stored under `produces.name`.
  `produces.schema` is **validation-only**: the parsed value is discarded, so
  the stored artifact is never stripped or transformed. A schema may validate a
  subset (for example, only `stdout`); a mismatch is
  `ARTIFACT_VALIDATION_FAILED` and is fatal, independent of `failOnError`.
- `when` runs with the workflow context; false yields `command.skipped` with no
  artifact.
- `workflow.output` may reference the command artifact; the default output
  handles a trailing command node.

## 6. Execution

### Seam

`Foundry.runCommand(input: CommandInput): Promise<CommandResult>` routes by
mode:

- **Embedded:** `spawn` on the host in `realpath(directory)/cwd`, no implicit
  shell, caller environment, `detached` process group. On timeout or abort the
  group is killed with `SIGKILL`; `timedOut`/`AbortError` are reported.
- **Isolated:** start only the executor (`ensureExecutor`, not the full
  host/control client), resolve and confine the host cwd, map it into
  `/workspace`, and call `Executor.exec`. The container runtime runs
  `docker exec -w <container cwd> <agent container> <command> <args>`; the host
  never executes the command and the control socket is never used. **A timeout
  or caller abort is always fatal and tears down the executor/container**, so
  the command cannot keep mutating the workspace into the next step or after
  the workflow ends. A closed or failed executor is `RUNTIME_BOOT_FAILED`; a
  subsequent run may start a fresh executor.
- **Client:** `streamWorkflow` rejects a command workflow at entry, before
  `workflow.started`, with `INVALID_DESCRIPTOR`. `when` cannot mask it.

`Executor.exec(input: { command; args; cwd; timeoutMs; signal? })` is added to
the executor interface; `cwd` is the container path. It returns
`ExecOutput = Omit<CommandResult, "cwd">`; `Foundry.runCommand` builds the
`CommandResult` and sets the relative `cwd`. The container set gets an
injectable `exec` seam plus a pure `buildExecArgs(resolved, input)` helper so
the argument builder is testable without Docker. The default exec uses a
dedicated `spawn`/capture path, **not** `ContainerRunner` (fixed 60 s timeout,
failing 16 MiB buffer); it supports a per-call timeout up to 30 minutes and
non-failing 1 MiB truncation.

`Foundry.runCommand` builds the `CommandResult` and sets `cwd` to the relative
cwd before returning, so embedded and isolated produce the same artifact shape.

`ensureExecutor` is a single lazy lifecycle: it creates the executor once,
dedupes concurrent starts, clears it on failure, and `ensureHost` reuses the
same executor. A command-only isolated workflow therefore starts one container
set, and a command followed by an agent step uses the same one. A command after
`Foundry.close()` is `RUNTIME_BOOT_FAILED`.

### Bounds and environment

- `timeoutMs` default 5 minutes, integer 1..30 minutes (0/negative rejected).
- stdout/stderr are captured up to 1 MiB each. After the cap the stream is
  **drained and discarded** (not destroyed) so the child never blocks on a full
  pipe; `truncated` is set. Truncation is not a failure.
- `cwd` must be relative and must contain no `..` segment at validation. At
  execution the host `directory/cwd` is realpath'd and must be contained in the
  run directory (symlink escapes rejected) and must exist; absolute paths and
  escapes are `INVALID_DESCRIPTOR`. Isolated maps the resolved host cwd, not a
  string join.
- No implicit shell: `spawn`/exec receives the command and args separately. An
  author may still run `sh` explicitly; the mode's trust domain, not the lack
  of a shell, is the boundary.
- `signal` aborts a running command (`AbortError`); abort ends the workflow.
  Embedded kills the process group; isolated tears down the executor/container,
  so the command cannot continue afterwards. A subsequent run may start a
  fresh executor.

### Failure taxonomy

| Situation | Code | `failOnError` applies? |
|---|---|---|
| Executor cannot start / closed (including daemon or binary unavailable during start) | `RUNTIME_BOOT_FAILED` | no |
| Post-start container launch failure (docker CLI ENOENT, daemon lost, exit 125/126/127) | `COMMAND_FAILED` | no (125–127 reserved in isolated) |
| Embedded spawn failure (ENOENT) | `COMMAND_FAILED` | no |
| Timed out (embedded kill or isolated teardown) | `COMMAND_FAILED` | no |
| Completed non-zero exit | `COMMAND_FAILED` when `failOnError` true; result when false | yes |
| Completed signal-killed (e.g. SIGSEGV) | same as non-zero | yes |
| Invalid descriptor/cwd/client mode | `INVALID_DESCRIPTOR` | no |
| `produces.schema` mismatch | `ARTIFACT_VALIDATION_FAILED` | no |
| Caller abort (embedded kill or isolated teardown) | aborted workflow | no |

`failed = timedOut || signal !== null || exitCode !== 0` for a completed result;
timeouts are fatal regardless of `failOnError`. In isolated mode, exit codes
125/126/127 are reserved for container launch/exec failures and are never
treated as a tolerated command result. On timeout `exitCode` is `null`,
`signal` is `null`, and `timedOut` is true (the mode's kill is not reported as a
command signal).

## 7. Workflow Integration

- `defineWorkflow` validates the node: unique `id`, non-empty `command`, string
  `args`, relative cwd without `..`, bounded `timeoutMs`, `produces.name`,
  boolean `failOnError`, function `when`; it rejects `agent`/`prompt`/
  `capabilities`/`budget`/`capture` fields and command nodes inside `parallel`.
  Symlink/realpath confinement is checked at execution, not definition.
- `streamWorkflow` dispatches command nodes before agent steps. It evaluates
  `when`, calls `foundry.runCommand`, validates the schema without transforming,
  stores the full result, and emits:
  - `command.started { workflowID, commandID, loopID?, iteration? }`
  - `command.completed { workflowID, commandID, artifact: { name, value: CommandResult }, failed, loopID?, iteration? }`
  - `command.failed { workflowID, commandID, error, loopID?, iteration? }`
  - `command.skipped { workflowID, commandID, loopID?, iteration? }`
- A fatal command error emits `command.failed` with a `WorkflowError` whose
  `stepID` is the command id, then `workflow.failed`. Client mode has no
  command events because it rejects at entry.
- `failOnError: false`: a completed non-zero/signal result is stored,
  `command.completed` is emitted with `failed: true`, and the workflow
  continues. The repair shape is `until: artifacts.test.exitCode === 0` and a
  repair step `when: artifacts.test.exitCode !== 0` (or `failed` via a helper).
- Command nodes are not subject to the workflow budget preflight (they have
  their own timeout), but their wall-clock time counts toward
  `Date.now() - workflowStart` for later agent-step preflights and the workflow
  aggregate `durationMs`. They contribute no token/cost/turn usage.
- An abort mirrors an aborted agent run: no `command.aborted` event, the
  workflow completes with status `"aborted"`; loop state follows existing
  behaviour (the aborted loop may not be recorded), which this change does not
  alter.
- Loops recompute `when` each iteration; the latest command artifact wins.

## 8. Security

- The command is **trusted workflow configuration**, not agent input. In
  embedded mode it runs on the host with the caller's privileges; in isolated
  mode it runs inside the jail and cannot reach host paths outside the
  container's mounts. `npm test` and similar repo scripts execute in the same
  trust domain as the mode, which is the point: isolated is the safe mode for
  untrusted repositories.
- The isolated path uses the container runtime from the host, not the control
  socket. The agent can read the control token, so a command endpoint there
  would let it bypass `allowShell` and the tool allowlist; `docker exec` from
  the host avoids that.
- The cwd confines where the command starts; it does not stop an explicit shell
  from changing directory inside the container. The mode's trust domain is the
  boundary, not "no shell".
- A command can mutate the workspace, print secrets, or run until its timeout;
  that is inherent in running tests. stdout/stderr can contain secrets;
  artifacts are sensitive like repo-state artifacts.
- A timed-out isolated command is stopped by tearing down the container, so it
  cannot race the next command.

## 9. Testing

- Types/validation: every field, invalid/unknown, absolute/`..` cwd rejected at
  definition, timeout bounds, command in parallel rejected, command in a loop
  accepted, `when` false skips, client mode rejected at workflow entry before
  `workflow.started`.
- Execution (embedded, fake/spawn): success; non-zero result; spawn failure
  fatal; timeout; signal-killed; output truncation (stream drained); cwd
  realpath/symlink/nonexistent; args with spaces stay one argument; abort;
  timeout-min validation.
- Isolated (fake exec/container): `buildExecArgs` includes cwd/container/
  command/args; `Executor.exec` forwards and returns `ExecOutput` (no cwd);
  `runCommand` maps the resolved host cwd and sets `result.cwd` to the relative
  value; the host never spawns the command; one executor for command-then-agent;
  closed/failed executor; timeout and abort tear down; Docker 125/126/127
  fatal.
- Workflow: success artifact; non-zero `failOnError` true/false; timeout always
  fatal; spawn failure with false; schema validation-only (a subset schema
  passes and the full result is stored; a mismatch fails); abort → aborted
  workflow; event ordering/tags; `workflow.output`; artifact collision; loop
  repair.
- Gated isolated: run `node -e` in the container and assert stdout/exit; a
  non-zero command fails/continues; a command-only repair loop converges; a
  container-only marker proves the host did not run it; teardown.
- Docs and threat model.

## 10. Phasing

1. Types/validation and the embedded runner (`runHostCommand`), error codes,
   `Foundry.runCommand`; fakes updated; tests.
2. Isolated `ensureExecutor`/`Executor.exec`/`buildExecArgs`; cwd mapping,
   timeout teardown, client rejection; tests.
3. Workflow node/events/artifact/failure/loop integration; tests.
4. Gated isolated test, guides, threat model, roadmap (H8a done, H8b remains).

## 11. Decisions

- A harness-run command node, not an agent step.
- Isolated execution via the container runtime from the host, never the control
  socket and never the host shell.
- `failOnError` tolerates a completed non-zero/signal result only; timeout,
  abort, launch, descriptor and schema failures are fatal.
- Isolated timeout or abort tears down the container; embedded kills the process group.
- Commands are sequential and not allowed in `parallel` in phase 1.
- No implicit shell; cwd confines the start; bounded output/time.
- Command wall-clock counts toward the workflow duration budget; no token/cost
  usage.
- The artifact is the full `CommandResult`; schemas are assertions, not filters.
- Client mode rejects command workflows at entry.
- Verify/refute steps are H8b.
