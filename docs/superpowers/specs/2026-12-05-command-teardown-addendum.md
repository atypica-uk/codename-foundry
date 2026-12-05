# Command Teardown — Addendum

**Date:** 2026-12-05
**Status:** Accepted
**Follow-up:** FUP-20
**Supersedes:** [Harness-run command gate design](2026-12-04-harness-command-gate-design.md), where it makes an isolated timeout/abort tear down the shared executor, and its "no implicit shell" mechanism for isolated commands: the PID bootstrap runs through `sh -c`, but the command and arguments are still passed separately as `"$@"`.

---

## 1. Why

The original gate design made an isolated command timeout or caller abort tear
down the shared executor and container set. That kept a timed-out command from
mutating the workspace, but it also aborted every concurrent run on the same
`Foundry`; in practice runs and commands were serialized by an unrelated
timeout.

## 2. Decision

Isolated command execution records the command's process-group PID in the
container's writable state directory and runs it through a small shell wrapper:

```sh
echo $$ > "$1"; shift; exec "$@"
```

On timeout or abort the host kills the `docker exec` client, then runs a short
cleanup `docker exec` that sends `SIGKILL` to the recorded process group and
removes the PID file. The agent container and the executor stay up.

The next command and any concurrent agent run reuse the same container set.

## 3. Limits

- A command that daemonizes into a different process group is not guaranteed to
  be killed by this cleanup. `Foundry.close()` still tears down the container
  set, and the workspace remains writable to a command that escaped its group.
- The cleanup call is bounded (about 1 s) and best-effort. It polls briefly for
  the PID file, validates that the content is numeric, and falls back to killing
  the single PID if the group kill fails. A failed cleanup can leave the command
  running; that does not fail the command result.
- The state directory is agent-writable, so a tampered PID file can only target
  another process in the same container.
- Embedded mode is unchanged: it kills the host process group directly.
- Client mode still rejects command execution.

## 4. Tests

The wiring tests assert that a timed-out or aborted command does not close or
replace the executor, that a concurrent boot is not disturbed, and that a later
command/run reuses the same executor. `buildExecArgs` covers the PID-file
wrapper.
