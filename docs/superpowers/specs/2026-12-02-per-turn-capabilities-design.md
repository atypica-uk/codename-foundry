# Per-Turn Capabilities — Design

**Date:** 2026-12-02
**Status:** Proposed
**Roadmap item:** H7b
**Source:** issue #28 lesson 8

---

## 1. Intent

Today an agent's tools and permissions are fixed for its whole life; an isolated
agent gets the per-agent manifest. A workflow cannot make planning read-only and
implementation writable without defining two agents.

This design adds an optional **`CapabilitySet`** to a run and to workflow steps.
In isolated mode the host sends it to the agent container before the prompt, and
the guard enforces it for that session. Capabilities can only **narrow** the
agent's manifest; they never widen it.

## 2. Goals

- `RunInput.capabilities?: CapabilitySet`.
- `StepDescriptor.capabilities?: CapabilitySet | ((ctx) => CapabilitySet)`, so a
  workflow can vary powers per step.
- A per-session, authenticated control path from the host to the in-container
  guard.
- Enforcement for: allowed tools, path roots, shell on/off. Network tools are
  not cap-controlled in phase 1; they remain manifest-denied.
- Narrow-only semantics; the agent manifest remains the ceiling.
- Fail closed on malformed capability state or control failures.
- Embedded/client modes reject a capability set explicitly rather than silently
  ignoring it.

## 3. Non-Goals

- Widening beyond the agent manifest, per-call approvals, or human-in-the-loop.
- A command allowlist for `shell` (shell is best-effort inside the container).
- Capabilities for custom tools (unsupported in isolated mode).
- Per-turn budgets/tokens (H10).
- Cross-run persistence of capabilities.
- Enforcing capabilities in embedded/client mode (no guard runs there).

## 4. Shape and Semantics

```ts
interface CapabilitySet {
  tools?: readonly string[];      // subset of the agent manifest allowlist
  paths?: readonly string[];      // roots under the run directory; omitted = the run directory
  allowShell?: boolean;  // false removes shell even if the manifest allows it
}
```

- **Narrow-only.** Effective tools = manifest allow ∩ run caps ∩ step caps
  (when present), minus manifest denies. A cap naming only known-but-unavailable
  tools filters to an empty set, which denies all (it never silently leaves the
  manifest allow in force). An unknown tool name or an unknown key is an
  `INVALID_DESCRIPTOR` (typos must fail loudly). Arrays are `readonly string[]`.
- **Paths.** Omitted = today's run-directory jail; a cap cannot widen it. When
  present, each root must resolve inside the run directory. `paths: []` denies
  all file tools. **Path intersection is containment-based:** a root inside
  another wins; disjoint root sets intersect to `[]` (deny all); `undefined`
  means unconstrained. Path caps constrain file tools only — `shell` can still
  touch anything in the run directory, so pair a path cap with
  `allowShell:false` (or exclude `shell` from `tools`) for a read-only turn.
- **Shell.** `allowShell: false` removes the `shell` tool for the session.
  `allowShell: true` does not add it when the manifest lacks it. Shell commands
  spawned internally by OpenCode (formatter/LSP) have no session identity and
  are governed only by the existing session-independent rules.
- **Network tools are not part of phase 1.** `webfetch`, `websearch`, browser
  and `mcp__*` are denied by the phase-1 manifest, so a capability field could
  not change anything; the public type omits it until a mode allows them.
- Capabilities apply to the whole run (all attempts and retries) and are
  replaced on the next run, so a reused session never keeps stale limits.

## 5. Architecture

```
host (Foundry)                agent container
  run/step caps ──control.sock (HMAC + control token)──► control server
                                                        │ writes
                                                        ▼
                                            /run/foundry/state/caps/<session>.json
                                                        │ read per tool call
                                                        ▼
                                                     guard ──► allow/deny
```

- A third per-instance secret, **controlToken**, is generated with the server
  password and proxy token. `Executor.start()` returns it plus
  `controlSocketPath` with the existing `ipcDir`/`socketPath`.
  `ResolvedIsolatedConfig` carries only the token; the socket path is derived
  from the IPC dir in `startContainerSet`. The token is mounted read-only at
  `/opt/foundry/secrets/control-token` (mode 0600), beside the server password.
- The agent entrypoint starts a small control HTTP server on
  `/run/foundry/control.sock`, requiring the control-token HMAC handshake and a
  `Authorization: Bearer <controlToken>` header on every request.
- **The control socket is part of readiness.** `start()`/`waitReady` includes a
  control health probe over the socket + handshake; if it is missing or
  unauthenticated the boot fails with `RUNTIME_BOOT_FAILED`, so the first run
  does not race it. A control failure before the prompt is `RUN_FAILED`; it is
  before `run.started` on the first attempt and after it on a retry.
- **Path space.** The API accepts absolute host path roots. The host validates
  each under the run directory with `mapCapabilityRoot(workspace, runDirectory,
  root)` — nearest-existing-ancestor realpath, run-directory containment,
  sibling/symlink rejection, and `[]` preserved — and maps it to a container
  path. `mapWorkspacePath` is not reused (it requires an existing directory and
  checks the workspace, not the run directory). The wire body and the state file
  contain **container paths only**; the guard realpaths them against
  `/workspace` and `realpathLoose` for create targets.
- Host calls `PUT /capabilities { sessionID, capabilities }` before the prompt
  and `DELETE /capabilities?sessionID=…` after the run (including failures,
  aborts and retries). Session IDs are validated (`^[A-Za-z0-9_-]+$`, bounded
  length) before path construction. The control server validates and writes the
  state file atomically at mode 0600 using a unique temp file; the control
  server and guard share one schema module so field names cannot drift.
- **No effective caps** means `DELETE` (removing any stale file for the session),
  not writing `{}`. A state file containing `{}` is baseline; `tools: []` /
  `paths: []` deny; malformed or unknown-shape state denies all.
- Control requests have a short timeout. `set` accepts the run's `AbortSignal`:
  an abort during set makes the run `aborted`, while a timeout/auth failure is
  `RUN_FAILED`. `clear` uses a fresh short timeout and never the run signal (so
  clearing after an abort is not itself aborted); a clear timeout is swallowed.
- The agent gets a writable tmpfs at `/run/foundry/state`
  (`mode=0700,size=8m`), not shared with the host. Only `sockets/` remains
  shared. The guard reads the state file per tool/permission call; missing =
  baseline, malformed = deny-all, and it does **not** cache missing files
  (cache key includes mtime+size, evicted on `ENOENT`).
- **Hook matrix:** `tool.execute.before` is the authoritative per-session
  enforcement point (it carries `sessionID`/`agent`), covering tools, paths and
  `allowShell:false`. `permission.evaluate` also has a session and applies path
  caps only to file actions with path-shaped resources; other resources are not
  narrowed there (the tool hook is authoritative). A malformed state sets
  `effect = "deny"` with a message rather than throwing. `shell.create.before`
  has no session identity, so it keeps only the existing session-independent
  rules (workdir/env/git/deny-list); per-session shell denial happens by denying
  the `shell` tool before it runs.
- A clear (`DELETE`) is best-effort and never changes a terminal event. Each run
  writes a fresh per-session file (or deletes it when there are no caps); a stale
  file for an older session is never read. There is no new event for a failed
  clear.
- The control client uses `assertHostSocketPath` and the same HMAC handshake as
  the server socket, with `controlToken`.

## 6. Public API

- `CapabilitySet` exported from `src/index.ts`.
- `RunInput.capabilities`.
- `WorkflowInput.capabilities?: CapabilitySet` gives a whole-workflow baseline;
  `StepDescriptor.capabilities?: CapabilitySet | ((ctx) => CapabilitySet)` is
  intersected with it (narrow-only).
- `runWorkflow`/`streamWorkflow` resolve step capabilities after `when` passes
  and before `step.started`; a throwing resolver fails the step with
  `INVALID_DESCRIPTOR`.
- A capability set on a run in embedded/client mode fails with
  `INVALID_DESCRIPTOR` and a message naming isolated mode.

## 7. Failure Modes

- Invalid `CapabilitySet` (tools/paths types, unknown tool name, path outside
  the run directory, bad resolver) → `INVALID_DESCRIPTOR` before the prompt.
- Control request/auth failure on the first attempt → `run.failed`
  (`RUN_FAILED`, environment) before `run.started`; on a retry (after
  `run.started`) it fails the attempt. A per-attempt `try/finally` covers
  prepare → set → abort check → attempt, so a clear runs even for an abort
  immediately after set.
- Malformed capability state in the guard → deny all tools for that session
  (fail closed) and report tool errors.
- A failed clear never changes a terminal event and is never reported as a run
  failure; the next run writes a fresh per-session file (stale files are never
  read for a new session). Container `close()` removes the tmpfs.

## 8. Security Notes

- Narrow-only means a compromised control path cannot grant more than the agent
  manifest. The agent can read its control token and rewrite its own state file,
  but shell is already arbitrary inside the container; the guard is
  defense-in-depth, not the boundary.
- Path roots are validated on the host and again in the guard (realpath).
- Capability files live on a container tmpfs, never on the host.
- Embedded/client rejection prevents a false sense of enforcement.

## 9. Testing

- Unit: normalization/intersection (tools incl. known-but-unavailable; paths
  nested/disjoint/one-sided; allowShell); unknown keys/tools; null bytes;
  embedded/client rejection with no host work; step resolver
  (static/function/throwing/invalid) on sequential and parallel nodes.
- Control: auth (token/HMAC), malformed bodies, session-ID validation, state
  file mode/atomicity, `{}` vs empty arrays, delete/unknown session (204),
  timeouts/abort, readiness failure without control.
- Guard: per-session tools/paths/shell; missing = baseline, `{}` = baseline,
  malformed/unknown = deny-all; no negative caching; two sessions isolated;
  permission resource filtering; shell bypass of path caps (documented, tested).
- Paths: host `mapCapabilityRoot` under the run directory, non-existent leaf,
  symlink escape, sibling prefix; container mapping.
- Wiring: set before prompt, clear after success/failure/abort; retry sets
  again; first-attempt vs retry failure ordering; control timeout.
- Gated: `createFoundry` + `runWorkflow` (not a manual client) with a stub
  provider; a read-only turn denies `write` while the next allows it; a step
  override; a session at `/workspace/sub` proves the guard's jail is the run
  directory; state cleanup.

## 10. Phasing

1. Public type, validation, `RunInput`/`WorkflowInput`/`StepDescriptor`,
   workflow threading with `INVALID_DESCRIPTOR` step failures, embedded/client
   rejection.
2. Control token/socket/state tmpfs, agent control server + shared schema,
   host control client with timeouts, Dockerfile/image copy, readiness.
3. Guard per-session enforcement (tools/paths/shell, permission resources,
   no negative cache).
4. Runtime wiring (map roots, set/clear/retry, no-cap delete) and gated
   integration through `createFoundry`/`runWorkflow`.
5. Docs, threat model, roadmap, follow-ups.

## 11. Decisions

- Capability roots must stay inside the run directory; a cap cannot widen beyond
  today's jail.
- `paths: []` and `tools: []` are explicit deny-all.
- Embedded/client reject capabilities rather than silently ignoring them.
- Network tools are already denied in phase 1, so there is no `network` field
  until a mode allows them.
- Run and step capabilities intersect; step capabilities never replace a run
  baseline.
- A control clear is best-effort and never changes the terminal event.
