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
- Enforcement for: allowed tools, path roots, shell on/off, network tools.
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
  tools?: string[];      // subset of the agent manifest allowlist
  paths?: string[];      // roots under the run directory; omitted = the run directory
  allowShell?: boolean;  // false removes shell even if the manifest allows it
}
```

- **Narrow-only.** Effective tools = manifest allow ∩ run caps ∩ step caps
  (when present), minus manifest denies. An explicit empty `tools` denies all.
  A known tool that the manifest does not allow is ignored; an unknown tool name
  is an `INVALID_DESCRIPTOR` (a typo should fail loudly).
- **Paths.** Omitted = the run directory (today's jail), never the whole
  workspace. When present, each root must realpath (or its nearest existing
  ancestor realpath) inside the run directory; a cap cannot widen outside it.
  `paths: []` denies all file tools. Roots are host paths at the API boundary
  and container paths on the wire (see §5).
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
  `controlSocketPath` with the existing `ipcDir`/`socketPath`. The token is
  mounted read-only at `/opt/foundry/secrets/control-token` (mode 0600), beside
  the server password.
- The agent entrypoint starts a small control HTTP server on
  `/run/foundry/control.sock`, requiring the control-token HMAC handshake and a
  `Authorization: Bearer <controlToken>` header on every request.
- **The control socket is part of readiness.** `start()`/`waitReady` includes a
  control health probe over the socket + handshake; if it is missing or
  unauthenticated the boot fails with `RUNTIME_BOOT_FAILED`, so the first run
  does not race it. Subsequent control failures are `RUN_FAILED` before
  `run.started`.
- **Path space.** The API accepts absolute host path roots. The host validates
  each under the run directory and maps it to the container path with the same
  workspace mapper used for `input.directory` (allowing a non-existent leaf when
  its nearest existing ancestor is inside). The wire body and the state file
  contain **container paths only**; the guard realpaths them against
  `/workspace` and `realpathLoose` for create targets.
- Host calls `PUT /capabilities { sessionID, capabilities }` before the prompt
  and `DELETE /capabilities?sessionID=…` after the run (including failures,
  aborts and retries). The control server validates and writes the state file
  atomically at mode 0600.
- The agent gets a writable tmpfs at `/run/foundry/state` (not shared with the
  host). Only `sockets/` remains shared. The guard reads the state file for the
  event's session ID on each tool/permission check; a missing file means
  baseline, a malformed file means deny-all.
- **Hook matrix:** `tool.execute.before` is the authoritative per-session
  enforcement point (it carries `sessionID`/`agent`), covering tools, paths and
  `allowShell:false`. `permission.evaluate` also has a session and applies path
  caps to its `resources` for edit/read actions. `shell.create.before` has no
  session identity, so it keeps only the existing session-independent rules
  (workdir/env/git/deny-list); per-session shell denial happens by denying the
  `shell` tool before it runs.
- A clear (`DELETE`) is best-effort and never changes a terminal event: the next
  run always writes a fresh capability state (or an empty one), so a stale file
  cannot persist across runs. There is no new event for a failed clear.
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
- Control request/auth failure → `run.failed` (`RUN_FAILED`, environment),
  before `run.started`, with the control error message.
- Malformed capability state in the guard → deny all tools for that session
  (fail closed) and report tool errors.
- A failed clear never changes a terminal event and is never reported as a run
  failure; the next run overwrites the state. Container `close()` removes the
  tmpfs.

## 8. Security Notes

- Narrow-only means a compromised control path cannot grant more than the agent
  manifest. The agent can read its control token and rewrite its own state file,
  but shell is already arbitrary inside the container; the guard is
  defense-in-depth, not the boundary.
- Path roots are validated on the host and again in the guard (realpath).
- Capability files live on a container tmpfs, never on the host.
- Embedded/client rejection prevents a false sense of enforcement.

## 9. Testing

- Unit: normalization/intersection; path containment (traversal, symlink,
  sibling prefix); embedded/client rejection; step resolver (static/function/
  throwing); validation errors.
- Control: auth (token/HMAC), malformed bodies, state file mode/atomicity,
  clear/delete, unknown session.
- Guard: per-session tools/paths/shell/network; missing state = baseline;
  malformed = deny-all; session isolation.
- Wiring: host sets caps before prompt, clears after success/failure/abort,
  sets again on retry; control failure fails before `run.started`.
- Gated: same agent runs twice — a narrowed read-only turn denies `write`, the
  next turn allows it; a workflow step overrides a step's caps; state cleared.
- Regression: embedded/client unchanged without capabilities.

## 10. Phasing

1. Public type, validation, `RunInput`/`StepDescriptor`, workflow threading,
   embedded/client rejection.
2. Control token/socket/state tmpfs, agent control server, host control client.
3. Guard per-session enforcement.
4. Runtime wiring (set/clear/retry) and gated integration.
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
