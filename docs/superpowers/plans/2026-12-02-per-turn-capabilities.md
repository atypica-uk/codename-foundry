# Per-Turn Capabilities (H7b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add narrow-only `CapabilitySet`s to runs and workflow steps, enforced per session by the isolated guard through an authenticated control socket.

**Architecture:** Public capability types and validation; `WorkflowInput`/`RunInput`/`StepDescriptor` threading; a third per-instance control token, a control Unix socket + per-session tmpfs state, a host control client, guard enforcement keyed by session; wiring sets/clears caps around each run.

**Tech Stack:** TypeScript, Zod, Node 24, Vitest, Docker (gated).

**Spec:** `docs/superpowers/specs/2026-12-02-per-turn-capabilities-design.md`

**Delivery:** 1 (API/threading), 2 (control plane), 3 (guard), 4 (wiring + gated), 5 (docs) as small PRs.

## Global Constraints

- Narrow-only: effective tools = manifest allow ∩ run caps ∩ step caps, minus denies. Empty `tools`/`paths` deny all. `allowShell:false` removes shell; true never adds it.
- Capability path roots are absolute host paths under the **run directory**; mapped to container paths before crossing the control socket. Omitted = run directory; no widening.
- Unknown tool names are `INVALID_DESCRIPTOR`; a known tool absent from the manifest is ignored (it is a maximum).
- Embedded/client reject `capabilities` with `INVALID_DESCRIPTOR` naming isolated mode.
- Control token is a third per-instance secret, mounted read-only; control socket health is part of readiness (`RUNTIME_BOOT_FAILED`).
- `tool.execute.before` is the per-session authority; `permission.evaluate` applies path caps where a session exists; `shell.create.before` stays session-independent.
- Malformed caps state in the guard = deny-all (fail closed).
- A failed control set fails before `run.started` (`RUN_FAILED`, environment); a failed clear never changes a terminal event.
- No comments in `src/`/`isolated/` beyond JSDoc; no new runtime deps.
- Every task ends with `mise run test && mise run typecheck && mise run typecheck-isolated` green.

## Review Focus

- A cap cannot widen tools, paths, or shell beyond the agent manifest or run directory.
- `tools: []`/`paths: []` really deny; unknown tools fail validation; a typo never silently widens.
- Paths cross the wire in container space; host and guard validate; symlinks/traversal/sibling prefixes are rejected.
- Control auth (HMAC + token) and readiness; first run cannot race the socket.
- Reused sessions and retries: caps are applied to every attempt and overwritten each run; stale caps cannot leak.
- Embedded/client fail loudly rather than ignoring caps.
- Failed set/clear behavior matches the contract; guard malformed state denies.

---

### Task 1: Public capability type, validation, run/step threading

**Files:**
- Create: `src/runtime/capabilities.ts`
- Modify: `src/runtime/events.ts`, `src/orchestration/workflow.ts`, `src/orchestration/run.ts`, `src/runtime/foundry.ts` (rejection), `src/index.ts`
- Test: `test/runtime/capabilities.test.ts`, `test/orchestration/run.test.ts`, `test/orchestration/workflow.test.ts`

**Interfaces:**
- `CapabilitySet { tools?: string[]; paths?: string[]; allowShell?: boolean }`.
- `KNOWN_TOOLS` (read/write/edit/glob/grep/shell/patch/cd; network/MCP names rejected).
- `validateCapabilities(input: unknown): CapabilitySet` — types, non-empty strings, known tools, absolute paths, no `..`; paths are host paths (containment checked later).
- `intersectCapabilities(a?: CapabilitySet, b?: CapabilitySet): CapabilitySet | undefined` — empty arrays stay empty; `allowShell` false wins.
- `WorkflowInput.capabilities?`, `StepDescriptor.capabilities?: CapabilitySet | ((ctx) => CapabilitySet)`.
- `RunInput.capabilities?`.

- [ ] Tests: valid/invalid shapes; unknown tool; relative path; `tools: []`; intersection (empty, allowShell, omitted); step resolver static/function/throw after `when`; effective caps passed to `foundry.stream` (fake foundry); embedded/client rejection before host work.
- [ ] Implement; export types/functions; update JSDoc; regenerate docs.
- [ ] Commit `feat: add per-turn capability types and workflow threading`.

---

### Task 2: Control token, socket, state and host client

**Files:**
- Modify: `src/runtime/isolated/config.ts`, `executor.ts`, `container.ts`
- Create: `src/runtime/isolated/controlClient.ts`
- Modify: `isolated/src/server.ts`; create `isolated/src/control.ts`
- Test: `test/runtime/isolated/controlClient.test.ts`, `container.test.ts`, `test/isolated/control.test.ts`

**Interfaces:**
- `ResolvedIsolatedConfig.controlToken` (third random secret), `controlSocketPath` (`<ipc>/sockets/control.sock`).
- `Executor.start()` returns `controlToken`, `controlSocketPath`.
- `setCapabilities(sessionID, caps)` / `clearCapabilities(sessionID)` over the control socket using `assertHostSocketPath` + HMAC (`controlToken`) + Bearer; JSON `PUT /capabilities`, `DELETE /capabilities?sessionID=`.
- Agent control server writes `/run/foundry/state/caps/<sessionID>.json` (0600, atomic rename) and serves health at `/health`.
- `waitReady` includes control `/health`; failure → `RUNTIME_BOOT_FAILED`.

- [ ] Tests: token is distinct from server/proxy; control token mounted read-only at `/opt/foundry/secrets/control-token`; state tmpfs arg; HMAC/token rejection; malformed body 400; state atomic/mode; delete; health; readiness fails without control.
- [ ] Implement host client/server and args/mounts.
- [ ] Commit `feat(isolated): add the capability control channel`.

---

### Task 3: Guard per-session enforcement

**Files:**
- Modify: `isolated/src/guard/index.ts`, `policy.ts`
- Test: `test/isolated/guardPolicy.test.ts`, `guardPlugin.test.ts`

**Interfaces:**
- Guard reads `<state>/caps/<sessionID>.json` on each `tool.execute.before` and `permission.evaluate` (bounded cache keyed by session + mtime).
- Effective tools = manifest allow ∩ caps.tools; empty caps = none; `allowShell:false` denies `shell`; paths: file tools must resolve under a cap root (or run dir when omitted); `paths: []` denies file tools.
- Malformed/missing-unreadable state = deny-all; missing file = baseline.
- `permission.evaluate` applies path caps to `resources`; ask still becomes deny.

- [ ] Tests: per-session tool narrowing/denial; shell denial; path roots, traversal/symlink/sibling; empty arrays; malformed state; two sessions isolated; baseline when absent; permission resource filtering.
- [ ] Implement; no changes to session-independent shell rules.
- [ ] Commit `feat(isolated): enforce per-session capabilities in the guard`.

---

### Task 4: Wire set/clear into runs and retries

**Files:**
- Modify: `src/runtime/foundry.ts`
- Test: `test/runtime/isolated/wiring.test.ts`

**Interfaces:**
- In isolated mode, after the session is prepared and before `run.started`/prompt: map/validate capability paths to container paths, `setCapabilities(sessionID, effectiveCaps)`.
- On every retry attempt (fresh session), set again; in `finally` (success, failure, abort) `clearCapabilities` best-effort.
- A failed set → `run.failed` (`RUN_FAILED`, environment, details) before `run.started`. A failed clear is swallowed.
- Non-isolated + caps → `INVALID_DESCRIPTOR` (from Task 1) before host start.

- [ ] Tests: set before prompt with mapped paths; cleared on success/failure/abort; re-set per retry session; set failure event ordering; clear failure does not alter terminal result; direct + workflow step caps end-to-end with a fake control client.
- [ ] Implement.
- [ ] Commit `feat(runtime): apply per-turn capabilities to isolated runs`.

---

### Task 5: Gated integration, docs, roadmap

**Files:**
- Modify: `test/integration/isolated.test.ts`
- Modify: `docs/guide/runtime.md`, `docs/security/threat-model.md`, `docs/roadmap.md`, `docs/isolated-executor-followups.md`

**Interfaces:** none public.

- [ ] Gated test: same agent, two runs — a `tools: ["read"]` turn denies a `write` tool call, then a baseline turn allows it; a workflow step with narrower caps; state file is removed/overwritten; control auth required.
- [ ] Docs: capability shape, narrow-only, path space, shell/network limits, control token/readiness, per-step workflow usage, failure behavior; threat model updates (agent can tamper with its own state but cannot widen the manifest; control token reachable).
- [ ] Roadmap: mark H7b done with PRs; move H4 dependency to H10 only if appropriate (H4 can now use per-turn deny defaults); update follow-ups (close any fixed, add new).
- [ ] Run all checks incl. gated; regenerate docs.
- [ ] Commit `docs: document per-turn capabilities`.

---

## Self-Review

**Spec coverage:** API/validation/threading → Task 1; control plane → Task 2; enforcement → Task 3; wiring/retry → Task 4; gated/docs/roadmap → Task 5. Narrow-only, path space, shell, no-network, embedded rejection → Tasks 1/3/5.

**Placeholder scan:** No TBD/TODO.

**Review Focus coverage:** widening → Tasks 1/3; empty sets/typos → Task 1/3; path crossing/containment → Tasks 2/3; control auth/readiness → Task 2; retries/stale caps → Task 4; embedded rejection → Task 1; set/clear/guard malformed → Tasks 3/4.
