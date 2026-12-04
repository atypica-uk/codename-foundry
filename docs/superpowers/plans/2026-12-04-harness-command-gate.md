# Harness-Run Command Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `command` workflow node that the harness executes in the mode's trust domain, recording a structured result and optionally gating a workflow or feeding a repair loop.

**Architecture:** A `CommandResult`/`CommandInput` module runs commands on the host (embedded) or via `docker exec` into the agent container (isolated) through a new `Executor.exec`; `streamWorkflow` dispatches `command` nodes, stores the result artifact, and emits `command.*` events. Client mode rejects command workflows at entry.

**Tech Stack:** TypeScript, Node `spawn`, Vitest, Docker, mise.

**Spec:** `docs/superpowers/specs/2026-12-04-harness-command-gate-design.md`

**Delivery:** four tasks (types + embedded runner, isolated exec, workflow integration, gated + docs).

## Global Constraints

- Command nodes are trusted workflow configuration, not agent input; no shell; `command` + `args` are separate.
- `timeoutMs` default 300_000, max 1_800_000. stdout/stderr captured up to 1 MiB each with `truncated` flags; truncation is not a failure.
- `cwd` is relative, realpath-contained in the run directory, and must exist; absolute paths/`..`/symlink escapes are `INVALID_DESCRIPTOR`.
- Embedded runs on the host with the caller's env. Isolated runs in the agent container via `docker exec` from the host; the control socket is never used for commands. A command-only isolated workflow starts only the executor, not the full host.
- Client mode rejects a command workflow at entry, before `workflow.started`, with `INVALID_DESCRIPTOR`; `when` cannot mask it.
- A spawn/CLI failure is always fatal `COMMAND_FAILED` (no result); `failOnError` only covers a returned result (non-zero or timed out).
- `failOnError` defaults true; false stores the result and continues with `command.completed.failed: true`.
- `produces.schema` is validation-only; the artifact is the full `CommandResult`; a mismatch is fatal `ARTIFACT_VALIDATION_FAILED`.
- An abort mirrors an aborted agent run: no `command.aborted` event; `workflow.completed` status `"aborted"`; loop `converged: false`.
- Commands do not contribute to `RunUsage` or budgets.
- No comments beyond JSDoc; no new deps; every task ends with its named checks.

## Review Focus

- A command that cannot launch (missing binary/docker) is fatal even with `failOnError: false`; only a returned result is optional.
- A non-zero/timeout with `failOnError: false` still produces the full artifact (`exitCode`, `timedOut`), so `until`/`when` can inspect it.
- A schema that omits `exitCode` is rejected, not silently stored.
- Isolated execution never spawns the command on the host and never uses the control socket; the container path is correct.
- Client mode rejects before `workflow.started` even when the command node would be skipped by `when`.
- Output truncation and timeout are reported correctly and do not corrupt the result.

---

### Task 1: Command types and the embedded runner

**Files:**
- Create: `src/runtime/command.ts`
- Modify: `src/runtime/foundry.ts`, `src/runtime/errors.ts`, `src/index.ts`
- Test: `test/runtime/command.test.ts`

**Interfaces:**
- `CommandInput = { command: string; args?: readonly string[]; directory: string; cwd?: string; timeoutMs?: number; signal?: AbortSignal }`.
- `CommandResult` as spec §5.
- `DEFAULT_COMMAND_TIMEOUT_MS = 300_000`, `MAX_COMMAND_TIMEOUT_MS = 1_800_000`, `COMMAND_OUTPUT_LIMIT_BYTES = 1_048_576`.
- `validateCommandInput(input)` — non-empty string command, string args, integer timeout in range, relative cwd.
- `runHostCommand(input): Promise<CommandResult>` — resolves `realpath(directory)/cwd`, confines it, spawns (no shell, detached process group), caps stdout/stderr, kills the group on timeout/abort, maps spawn failure to `COMMAND_FAILED`.
- `FoundryErrorCode` gains `COMMAND_FAILED` (kind `environment`, retryable false).
- `Foundry.runCommand(input): Promise<CommandResult>`:
  - embedded → `runHostCommand`;
  - isolated/client → throw `INVALID_DESCRIPTOR` for now (Task 2 fills isolated, client stays rejecting).

- [ ] **Step 1: Write failing tests** in `test/runtime/command.test.ts`: success; non-zero result; spawn failure (missing binary) → `COMMAND_FAILED`; timeout (`timedOut: true`, `exitCode: null`); stdout/stderr truncation flags at the cap; cwd relative resolution; absolute/`..`/symlink escape/ nonexistent → `INVALID_DESCRIPTOR`; args with spaces stay one argument; abort → `AbortError`; validation of empty command/timeout bounds.
- [ ] **Step 2: Run** `mise run test -- test/runtime/command.test.ts`; expect failures.
- [ ] **Step 3: Implement** the module, error code and `Foundry.runCommand` embedded path.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`; regenerate `docs/api`.
- [ ] **Step 5: Commit** `feat: add command execution types and the embedded runner`.

---

### Task 2: Isolated execution via the container

**Files:**
- Modify: `src/runtime/isolated/executor.ts`, `src/runtime/isolated/container.ts`, `src/runtime/foundry.ts`
- Test: `test/runtime/isolated/container.test.ts`, `test/runtime/foundry.test.ts`, `test/runtime/isolated/wiring.test.ts` (fakes)

**Interfaces:**
- `Executor.exec(input: { command; args; cwd; timeoutMs; signal? }): Promise<CommandResult>`; cwd is the **container** path.
- `ContainerSetOptions.exec?: ContainerExec` with `ContainerExec = (input) => Promise<CommandResult>`; the default uses `spawn` of the container CLI (`resolved.command`) as `["exec", "-w", cwd, resolved.containerName, command, ...args]`, stdin ignored, stdout/stderr capped, per-call timeout, abort, `COMMAND_FAILED` on launch failure. It does **not** use `ContainerRunner`/`withCommandTimeout`.
- `IsolatedContainer.exec(input)` implemented with that seam; `createExecutor` forwards it.
- `Foundry.runCommand` isolated path: lazily start the executor only (`ensureExecutor`), map `input.directory` with `mapWorkspacePath`, join the relative cwd, validate under `/workspace`, call `executor.exec`. It does not create the SDK client or wait for model readiness. `ensureHost` must reuse an already-started executor.
- Missing/closed executor → `RUNTIME_BOOT_FAILED`; client → `INVALID_DESCRIPTOR`.

- [ ] **Step 1: Write failing tests**: container set `exec` builds the `docker exec` args (cwd, container name, command, args), caps/timeout/abort, launch failure; `Executor.exec` forwards; `Foundry.runCommand` isolated uses the container path (fake exec) and starts only the executor (no client/models); the host never spawns the command; closed executor; client rejection.
- [ ] **Step 2: Run** `mise run test -- test/runtime/isolated/container.test.ts test/runtime/foundry.test.ts`; expect failures.
- [ ] **Step 3: Implement** the exec seam, executor method and isolated routing; update `Executor` fakes.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run typecheck-isolated && mise run docs-check`.
- [ ] **Step 5: Commit** `feat(isolated): execute command gates in the agent container`.

---

### Task 3: Workflow command node, events and artifacts

**Files:**
- Modify: `src/orchestration/workflow.ts`, `src/orchestration/run.ts`, `src/orchestration/events.ts`, `src/index.ts`
- Test: `test/orchestration/workflow.test.ts`, `test/orchestration/run.test.ts`, `test/orchestration/events.test.ts`

**Interfaces:**
- `CommandDescriptor` as spec §5; `WorkflowNode` includes it; `LoopDescriptor.steps: WorkflowNode[]` (nested loops/parallels still rejected); `ParallelDescriptor.steps` stays agent steps and rejects commands.
- `defineWorkflow` validation: unique id, command/args/timeout/cwd/produces/failOnError/when, reject `agent`/`prompt`/`capabilities`/`budget`/`capture`, reject commands in `parallel`; `workflow.output` may reference the command artifact; default output handles a trailing command node.
- `WorkflowEvent` adds:
  - `command.started { workflowID, commandID, loopID?, iteration? }`
  - `command.completed { workflowID, commandID, artifact, failed, loopID?, iteration? }`
  - `command.failed { workflowID, commandID, error, loopID?, iteration? }`
  - `command.skipped { workflowID, commandID, loopID?, iteration? }`
- `streamWorkflow`: reject a command workflow in client mode at entry, before `workflow.started`; dispatch command nodes (after `when`), call `foundry.runCommand`, validate `produces.schema` without transforming, store the full result, emit events, and apply the error taxonomy (non-zero/timeout + `failOnError`; spawn/descriptor/schema fatal; abort → aborted result).
- Error codes: `COMMAND_FAILED` (ran and failed, fatal when `failOnError`), `INVALID_DESCRIPTOR` (descriptor/cwd/client), `ARTIFACT_VALIDATION_FAILED` (schema).

- [ ] **Step 1: Write failing tests**: validation (fields, cwd, parallel, loop), client rejection before `workflow.started` even with `when:false`, success artifact, non-zero `failOnError` true/false, timeout, spawn failure with false, schema validation-only (full result stored; schema omitting `exitCode` fails), abort → aborted workflow/loop converged false, event ordering/tags, `workflow.output`, artifact collision.
- [ ] **Step 2: Run** `mise run test -- test/orchestration/workflow.test.ts test/orchestration/run.test.ts`; expect failures.
- [ ] **Step 3: Implement** the descriptor, validation, events and dispatch.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run docs-check`; regenerate docs.
- [ ] **Step 5: Commit** `feat: add harness-run command nodes to workflows`.

---

### Task 4: Gated test, guides, threat model, roadmap

**Files:**
- Modify: `test/integration/isolated.test.ts`
- Modify: `docs/guide/workflows.md`, `docs/guide/control-flow.md`, `docs/guide/runtime.md`, `docs/security/threat-model.md`, `SECURITY.md` if needed, `docs/roadmap.md`

- [ ] Gated isolated: a command node runs `node -e "process.stdout.write('ok')"` in the container and records stdout/exit 0; a non-zero command fails with `failOnError: true` and continues with `false`; a repair-loop shape (`until` on `exitCode`, a `when`-guarded fix step) converges; teardown is normal. Confirm the host did not execute the command (e.g. a marker only the container can create).
- [ ] Docs: `workflows.md` (node shape, `failOnError`, result artifact, repair loop, no shell/cwd/timeout), `control-flow.md` (loops, `when`, sequential-only), `runtime.md` (embedded host vs isolated jail vs client rejection, env, no shell), threat model/SECURITY (trusted config, jail execution, agent cannot invoke it, sensitive output), roadmap H8a done and H8b remains.
- [ ] Run `mise run test && mise run typecheck && mise run typecheck-isolated && mise run build && mise run test-examples && mise run docs-check` and `mise run test-isolated-integration`; regenerate docs.
- [ ] Commit `test+docs: prove and document the harness command gate`.

---

## Self-Review

**Spec coverage:** types/embedded runner → Task 1; isolated exec → Task 2; workflow/events/artifact/failure → Task 3; gated/docs/threat model/roadmap → Task 4.

**Placeholder scan:** No TBD/TODO; the H8a roadmap PR number is filled after opening.

**Review Focus coverage:** launch failure fatal → Task 1/3; non-zero artifact → Task 1/3; schema-only validation → Task 3; isolated never host/control → Task 2; client before `workflow.started` → Task 3; truncation/timeout → Task 1/4.
