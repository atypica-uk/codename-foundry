# Harness-Run Command Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `command` workflow node that the harness executes in the mode's trust domain, recording a structured result and optionally gating a workflow or feeding a repair loop.

**Architecture:** A `CommandResult`/`CommandInput` module runs commands on the host (embedded) or via `docker exec` into the agent container (isolated) through `Executor.exec` and a single `ensureExecutor`; `streamWorkflow` dispatches `command` nodes, stores the full result artifact, and emits `command.*` events. Client mode rejects command workflows at entry.

**Tech Stack:** TypeScript, Node `spawn`, Vitest, Docker, mise.

**Spec:** `docs/superpowers/specs/2026-12-04-harness-command-gate-design.md`

**Delivery:** four tasks (types + embedded runner, isolated exec, workflow integration, gated + docs).

## Global Constraints

- Command nodes are trusted workflow configuration, not agent input; no implicit shell; `command` + `args` separate.
- `timeoutMs` default 300_000, integer 1..1_800_000. stdout/stderr capped at 1 MiB each; after the cap the stream is **drained and discarded**; `truncated` flags; truncation is not a failure.
- `cwd` relative; no `..` at validation; at execution `realpath(directory/cwd)` must be contained in the run directory and exist. Isolated maps the resolved host cwd, not a string join.
- Embedded: host `spawn`, caller env, detached group, `SIGKILL` on timeout/abort. Isolated: container `docker exec` from the host, never the control socket; a **timeout or abort is always fatal and tears down the executor/container**. Client rejects at workflow entry, before `workflow.started`; `when` cannot mask it.
- `failOnError` tolerates only a **completed non-zero/signal-killed result**. Launch failure, timeout, abort, descriptor/cwd and schema errors are fatal.
- `produces.schema` is validation-only; the stored artifact is the full `CommandResult`; the parsed value is discarded. A mismatch is fatal `ARTIFACT_VALIDATION_FAILED`.
- Command wall-clock counts toward workflow `maxDurationMs` (and the aggregate `durationMs`); commands contribute no token/cost/turn usage and are not preflight-rejected.
- An abort mirrors an aborted agent run: no `command.aborted`; `workflow.completed` status `"aborted"`; existing loop-state behaviour is unchanged.
- Constants: `DEFAULT_GATE_TIMEOUT_MS`, `MAX_GATE_TIMEOUT_MS`, `GATE_OUTPUT_LIMIT_BYTES` (avoid the existing container `DEFAULT_COMMAND_TIMEOUT_MS`).
- No comments beyond JSDoc; no new deps; every task ends with its named checks.

## Review Focus

- Launch failure is fatal even with `failOnError: false`; only a completed non-zero/signal result is optional.
- Non-zero/signal with `failOnError: false` still stores the full artifact (`exitCode`, `signal`, `timedOut`), so `until`/`when` can inspect it.
- A schema that validates a subset still stores the full result; a schema mismatch is fatal.
- Isolated execution never spawns on the host and never uses the control socket; cwd is realpath-confined and the same relative cwd appears in the artifact in both modes.
- Client mode rejects before `workflow.started` even when `when` is false.
- Truncation drains rather than destroys; timeout kills/tears down; a timed-out isolated command cannot race the next step.

---

### Task 1: Command types and the embedded runner

**Files:**
- Create: `src/runtime/command.ts`
- Modify: `src/runtime/foundry.ts`, `src/runtime/errors.ts`, `src/index.ts`
- Test: `test/runtime/command.test.ts`, and update `Foundry` literals in `test/orchestration/run.test.ts`, `test/factory-workflow.test.ts`

**Interfaces:**
- `CommandInput` per spec §5 (`directory` required), `CommandResult` per spec §5.
- `DEFAULT_GATE_TIMEOUT_MS`, `MAX_GATE_TIMEOUT_MS`, `GATE_OUTPUT_LIMIT_BYTES`.
- `validateCommandInput(input)` — non-empty string command; string args; `directory`; relative cwd without `..`; integer timeout 1..max.
- `runHostCommand(input): Promise<CommandResult>` — resolves and confines `realpath(directory/cwd)`; spawns no-shell detached; captures/drains stdout/stderr to 1 MiB each; kills the group with `SIGKILL` on timeout/abort; `result.cwd` is the relative cwd; spawn failure → `COMMAND_FAILED`.
- `FoundryErrorCode` gains `COMMAND_FAILED` (kind `environment`, retryable false).
- `Foundry.runCommand(input): Promise<CommandResult>`; a closed foundry → `RUNTIME_BOOT_FAILED`. Embedded path implemented; isolated/client throw `INVALID_DESCRIPTOR` for now.
- Add `runCommand` to the `Foundry` fakes in the two test files.

- [ ] **Step 1: Write failing tests** in `test/runtime/command.test.ts`: success; non-zero result; spawn failure → `COMMAND_FAILED`; timeout (`timedOut:true`, `exitCode:null`, `signal:null`); signal-killed result; truncation drains and flags; cwd relative/absolute/`..`/symlink/nonexistent; args with spaces stay one argument; abort → `AbortError`; validation (empty command, timeout 0/negative/too large, absolute cwd).
- [ ] **Step 2: Run** `mise run test -- test/runtime/command.test.ts`; expect failures.
- [ ] **Step 3: Implement** the module, error code, `Foundry.runCommand` embedded path, and the fake updates.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`; regenerate and stage `docs/api`.
- [ ] **Step 5: Commit** `feat: add command execution types and the embedded runner`.

---

### Task 2: Isolated execution via the container

**Files:**
- Modify: `src/runtime/isolated/executor.ts`, `src/runtime/isolated/container.ts`, `src/runtime/foundry.ts`
- Test: `test/runtime/isolated/container.test.ts`, `test/runtime/foundry.test.ts`, `test/runtime/isolated/wiring.test.ts` (fakes)

**Interfaces:**
- `ExecOutput = Omit<CommandResult, "cwd">`; `Executor.exec(input: { command; args; cwd; timeoutMs; signal? }): Promise<ExecOutput>`; cwd is the container path and is not returned.
- `buildExecArgs(resolved, input): string[]` — pure; `["exec","-w",cwd,resolved.containerName,command,...args]`.
- `ContainerSetOptions.exec?: ContainerExec` (`(input) => Promise<ExecOutput>`); `IsolatedContainer.exec` is typed the same. The default uses a dedicated `spawn` of `resolved.command` with `buildExecArgs`, stdin ignored, 1 MiB draining caps, per-call timeout, abort; **not** `ContainerRunner`.
- `IsolatedContainer.exec(input)`; `createExecutor` forwards it.
- `Foundry.runCommand` isolated: `ensureExecutor` (single lazy executor; dedupe concurrent starts, clear on failure; `ensureHost` reuses it), realpath/confine the host `directory/cwd`, map the resolved host cwd with `mapWorkspacePath`, call `executor.exec`, build the `CommandResult` with the relative cwd. No SDK client/model readiness. Timeout **and abort** close the executor and clear the active executor; timeout/launch failure fails `COMMAND_FAILED`, abort ends the workflow. Docker exit 125/126/127 are launch failures (`COMMAND_FAILED`, fatal, reserved). Closed/failed executor/daemon at start → `RUNTIME_BOOT_FAILED`.
- Client path stays `INVALID_DESCRIPTOR`.

- [ ] **Step 1: Write failing tests**: `buildExecArgs` exact argv; fake exec sees the mapped container cwd and returns `ExecOutput`; the host never spawns the command; `result.cwd` stays relative; command-then-agent uses one executor (fake start count); timeout and abort close the executor; Docker 125/126/127 fatal; closed executor/daemon at start → `RUNTIME_BOOT_FAILED`; client rejection.
- [ ] **Step 2: Run** `mise run test -- test/runtime/isolated/container.test.ts test/runtime/foundry.test.ts`; expect failures.
- [ ] **Step 3: Implement** `ensureExecutor`, the exec seam/helper, cwd mapping and timeout/abort teardown; update fakes.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run typecheck-isolated && mise run docs-check`.
- [ ] **Step 5: Commit** `feat(isolated): execute command gates in the agent container`.

---

### Task 3: Workflow command node, events and artifacts

**Files:**
- Modify: `src/orchestration/workflow.ts`, `src/orchestration/run.ts`, `src/orchestration/events.ts`, `src/index.ts`
- Test: `test/orchestration/workflow.test.ts`, `test/orchestration/run.test.ts`, `test/orchestration/events.test.ts`, `test/factory-workflow.test.ts`

**Interfaces:**
- `CommandDescriptor` per spec §5; `WorkflowNode` includes it; `LoopStep = StepDescriptor | CommandDescriptor`; `LoopDescriptor.steps: LoopStep[]`; `ParallelDescriptor.steps` stays agent steps and rejects commands.
- `defineWorkflow`: unique id; command/args/timeout/produces/failOnError/when; relative cwd without `..`; reject `agent`/`prompt`/`capabilities`/`budget`/`capture`; reject commands in `parallel`; output/default-output handles a trailing command. Symlink/realpath confinement is execution-time, not definition-time.
- `WorkflowEvent` adds `command.started`, `command.completed { artifact: { name; value: CommandResult }; failed }`, `command.failed`, `command.skipped`, all with loop tags.
- `streamWorkflow`: client mode rejects at entry before `workflow.started`; `when` first; call `foundry.runCommand({ command, args, directory: input.directory ?? process.cwd(), cwd, timeoutMs, signal: input.signal })`; validate `produces.schema` without transforming; store the full result; emit events; apply the taxonomy (completed non-zero/signal + `failOnError`; timeout/launch/descriptor/schema fatal; abort → aborted workflow).
- `WorkflowError` `stepID` is the command id for command failures; details use a `commandResultToJson` helper.
- Command wall-clock counts toward the workflow duration; no usage contribution; no budget preflight for command nodes.

- [ ] **Step 1: Write failing tests**: validation (fields, `..`/absolute cwd, parallel, loop), client rejection before `workflow.started` with `when:false`, success artifact, non-zero `failOnError` true/false, timeout always fatal, spawn failure with false, schema subset passes and stores the full result, schema mismatch fatal, signal-killed failure, abort → aborted, event ordering/tags, `workflow.output`, artifact collision, loop repair, duration counts toward the next agent preflight.
- [ ] **Step 2: Run** `mise run test -- test/orchestration/workflow.test.ts test/orchestration/run.test.ts`; expect failures.
- [ ] **Step 3: Implement** the descriptor, validation, events and dispatch; add `runCommand` to `fakeFoundry`.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`; regenerate and stage `docs/api`.
- [ ] **Step 5: Commit** `feat: add harness-run command nodes to workflows`.

---

### Task 4: Gated test, guides, threat model, roadmap

**Files:**
- Modify: `test/integration/isolated.test.ts`
- Modify: `docs/guide/workflows.md`, `docs/guide/control-flow.md`, `docs/guide/runtime.md`, `docs/security/threat-model.md`, `SECURITY.md` if needed, `docs/roadmap.md`

- [ ] Gated isolated: a command node runs `node -e "process.stdout.write('ok')"` in the container and records stdout/exit 0; a non-zero command fails with `failOnError: true` and continues with `false`; a command-only repair loop (`node -e` that writes a container `/tmp` marker on the first run and exits 0 on the second) converges; a container-only `fs.writeFileSync("/tmp/foundry-gate-<random>", ...)` proves the host did not run it; teardown.
- [ ] Docs: `workflows.md` (node shape, full result artifact, `failOnError` scope, repair loop, no implicit shell/cwd/timeout, sequential-only), `control-flow.md` (loops, `when`, sequential), `runtime.md` (embedded host vs isolated jail vs client rejection, env, command-only boot, timeout teardown), threat model/SECURITY (trusted config, jail execution, agent cannot invoke it, output sensitivity, cwd start not a jail), roadmap split H8 into H8a (done) and H8b (remaining).
- [ ] Run `mise run test && mise run typecheck && mise run typecheck-isolated && mise run build && mise run test-examples && mise run docs-check` and `mise run test-isolated-integration`; regenerate docs.
- [ ] Commit `test+docs: prove and document the harness command gate`.

---

## Self-Review

**Spec coverage:** types/embedded runner → Task 1; isolated exec/cwd/timeout → Task 2; workflow/events/artifact/failure → Task 3; gated/docs/threat model/roadmap → Task 4.

**Placeholder scan:** No TBD/TODO; the H8a roadmap PR number is filled after opening.

**Review Focus coverage:** launch fatal → Task 1/3; non-zero artifact → Task 1/3; schema subset → Task 3; isolated never host/control and relative cwd → Task 2; client entry → Task 3; truncation/drain and timeout teardown → Task 1/2/4.
