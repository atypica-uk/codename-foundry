# Per-Turn Capabilities (H7b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add narrow-only `CapabilitySet`s to runs and workflow steps, enforced per session by the isolated guard through an authenticated control socket.

**Architecture:** Public capability types and validation; `WorkflowInput`/`RunInput`/`StepDescriptor` threading; a third per-instance control token, a control Unix socket + per-session tmpfs state, a host control client, guard enforcement keyed by session; wiring sets/clears caps around each run.

**Tech Stack:** TypeScript, Zod, Node 24, Vitest, Docker (gated).

**Spec:** `docs/superpowers/specs/2026-12-02-per-turn-capabilities-design.md`

**Delivery:** 1 (API/threading), 2 (control plane), 3 (guard), 4 (wiring), 5 (gated + docs) as small PRs.

## Global Constraints

- Narrow-only: effective tools = manifest allow ∩ run caps ∩ step caps, minus denies. Empty `tools`/`paths` deny all. `allowShell:false` removes shell; true never adds it.
- Capability path roots are absolute host paths under the **run directory**; mapped to container paths before crossing the control socket. Omitted = run directory; no widening.
- Unknown tool names or unknown keys are `INVALID_DESCRIPTOR`; a cap naming only known-but-unavailable tools filters to an empty set, which denies all.
- Embedded/client reject `capabilities` with `INVALID_DESCRIPTOR` naming isolated mode.
- Control token is a third per-instance secret, mounted read-only; control socket health is part of readiness (`RUNTIME_BOOT_FAILED`).
- `tool.execute.before` is the per-session authority; `permission.evaluate` applies path caps where a session exists; `shell.create.before` stays session-independent.
- Malformed caps state in the guard = deny-all (fail closed).
- A failed control set fails before `run.started` on the first attempt and after it on a retry (`RUN_FAILED`, environment); a failed clear never changes a terminal event. An abort during set makes the run `aborted`.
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
- Test: `test/runtime/capabilities.test.ts`, `test/runtime/foundry.test.ts`, `test/orchestration/run.test.ts`, `test/orchestration/workflow.test.ts`

**Interfaces:**
- `CapabilitySet { tools?: readonly string[]; paths?: readonly string[]; allowShell?: boolean }`.
- `KNOWN_TOOLS` (read/write/edit/glob/grep/shell/patch/cd; network/MCP names rejected).
- `validateCapabilities(input: unknown): CapabilitySet` — types, non-empty strings, known tools, **unknown keys rejected**, absolute paths, no `..`/NUL; paths are host paths (containment checked later). A cap naming only known-but-unavailable tools filters to an empty set (deny all), never "ignore".
- `intersectCapabilities(a?: CapabilitySet, b?: CapabilitySet): CapabilitySet | undefined` — tools intersect (empty stays empty); `allowShell` false wins; paths use containment-based roots (nested wins, disjoint → `[]`, undefined = unconstrained).
- `WorkflowInput.capabilities?`, `StepDescriptor.capabilities?: CapabilitySet | ((ctx) => CapabilitySet)`.
- `RunInput.capabilities?`.

- [ ] Tests: valid/invalid shapes (incl. unknown keys, `tools: ["patch"]`, null bytes); relative path; `tools: []`; intersection (tools, nested/disjoint paths, allowShell, omitted); step resolver static/function/throw/invalid after `when` on sequential and parallel nodes → `INVALID_DESCRIPTOR` step failures; effective caps passed to `foundry.stream`; embedded/client rejection in `foundry.test.ts` with no host/prompt work.
- [ ] Implement; export types/functions; update JSDoc; regenerate docs.
- [ ] Commit `feat: add per-turn capability types and workflow threading`.

---

### Task 2: Control token, socket, state and host client

**Files:**
- Modify: `src/runtime/isolated/config.ts`, `executor.ts`, `container.ts`
- Create: `src/runtime/isolated/controlClient.ts`
- Modify: `isolated/src/server.ts`; create `isolated/src/control.ts`, `isolated/src/capabilityState.ts`
- Modify: `isolated/Dockerfile`
- Test: `test/runtime/isolated/controlClient.test.ts`, `container.test.ts`, `configFile.test.ts`, `config.test.ts`, `wiring.test.ts`, `test/isolated/control.test.ts`, `image.test.ts`

**Interfaces:**
- `ResolvedIsolatedConfig.controlToken` (third random secret). `controlSocketPath` is derived in `startContainerSet` and returned by `IsolatedContainer`/`Executor.start()`, not stored in the resolved config.
- `Executor.start()` returns `controlToken`, `controlSocketPath`.
- `setCapabilities(sessionID, caps, signal?)` / `clearCapabilities(sessionID, signal?)` over the control socket using `assertHostSocketPath` + HMAC (`controlToken`) + Bearer; JSON `PUT /capabilities`, `DELETE /capabilities?sessionID=`; short timeouts.
- `capabilityState.ts` is the shared writer/reader schema; session IDs must match `^[A-Za-z0-9_-]+$` before path construction.
- Agent control server writes `/run/foundry/state/caps/<sessionID>.json` (0600, unique temp + rename) and serves `/health`.
- `waitReady` includes control `/health`; failure → `RUNTIME_BOOT_FAILED`.
- Dockerfile copies `dist/control.js`, `dist/capabilityState.js`, `dist/handshake.js` and build-checks them; `test/isolated/image.test.ts` also copies `capabilityState.js` into its synthetic image root and asserts the guard entry still loads.
- Integration mount expectations add the read-only `/opt/foundry/secrets/control-token` mount.

- [ ] Tests: token distinct and assertion updates in `config.test.ts`/`configFile.test.ts`/`wiring.test.ts`; control token mounted read-only; state tmpfs `mode=0700,size=8m`; HMAC/token rejection; malformed body/session ID 400; state atomic/mode; delete; unknown session 204; `{}` vs empty arrays; timeout/abort; health; readiness fails without control; Dockerfile copies and build-checks all modules.
- [ ] Implement host client/server and args/mounts.
- [ ] Commit `feat(isolated): add the capability control channel`.

---

### Task 3: Guard per-session enforcement

**Files:**
- Modify: `isolated/src/guard/index.ts`, `policy.ts`
- Test: `test/isolated/guardPolicy.test.ts`, `guardPlugin.test.ts`

**Interfaces:**
- Guard reads `<state>/caps/<sessionID>.json` on each `tool.execute.before` and `permission.evaluate`; cache key includes mtime+size, never caches a missing file, evicts on `ENOENT`.
- Effective tools = manifest allow ∩ caps.tools; empty caps = none; `allowShell:false` denies `shell`; paths: file tools must resolve under a cap root (or run dir when omitted); `paths: []` denies file tools.
- Missing state or `{}` = baseline; malformed/unknown = deny-all. `permission.evaluate` narrows only file actions with path-shaped resources; malformed state sets `effect = "deny"`; shell is not constrained by path caps (tested/documented).

- [ ] Tests: per-session tool narrowing/denial; shell denial; path roots, traversal/symlink/sibling; empty arrays; `{}` baseline; malformed/unknown-shape state and malformed permission resources deny; no negative caching; two sessions isolated; baseline when absent; permission resource filtering; unit-level shell bypass of path caps.
- [ ] Implement; no changes to session-independent shell rules.
- [ ] Commit `feat(isolated): enforce per-session capabilities in the guard`.

---

### Task 4: Wire set/clear into runs and retries

**Files:**
- Modify: `src/runtime/foundry.ts`
- Create: `src/runtime/isolated/capabilities.ts` with `mapCapabilityRoot(workspace, runDirectory, root)` (realpath of nearest existing ancestor; run-dir containment; sibling/symlink rejection; `[]` preserved)
- Test: `test/runtime/isolated/wiring.test.ts`, `capabilities.test.ts`

**Interfaces:**
- In isolated mode, after the session is prepared and before `run.started` on the first attempt: map/validate capability paths inside the run directory to container paths, `setCapabilities(sessionID, effectiveCaps, signal)`.
- On every retry attempt (fresh session), set again; a per-attempt `try/finally` (prepare → set → abort check → attempt) clears caps for success, failure and abort.
- No effective caps → `DELETE` (do not write `{}`).
- A failed set on the first attempt → `run.failed` (`RUN_FAILED`, environment) before `run.started`; on a retry it fails after `run.started`. A failed clear is swallowed.
- Non-isolated + caps → `INVALID_DESCRIPTOR` (from Task 1) before host start.

- [ ] Tests: mapped paths (under run dir, non-existent leaf, workspace sibling rejected, symlink escape, sibling prefix); set before prompt; cleared on success/failure/abort; re-set per retry session; set timeout/failure ordering (first vs retry); clear failure does not alter terminal; direct + workflow step caps with a fake control client; no-cap delete.
- [ ] Implement.
- [ ] Commit `feat(runtime): apply per-turn capabilities to isolated runs`.

---

### Task 5: Gated integration, docs, roadmap

**Files:**
- Modify: `test/integration/isolated.test.ts`
- Modify: `docs/guide/runtime.md`, `docs/security/threat-model.md`, `docs/roadmap.md`, `docs/isolated-executor-followups.md`

**Interfaces:** none public.

- [ ] Gated test through `createFoundry` + `runWorkflow` with a test-only internals hook (`__onIsolatedStart({ resolved, controlSocketPath, controlToken })`) so the stub provider can attach to the created network and bad control auth/state can be inspected. Keep the existing `startContainerSet` boundary test as well; this is additive, not a replacement.
- [ ] Docs: capability shape, narrow-only, path space, shell/network limits, control token/readiness, per-step workflow usage, failure behavior; threat model updates (agent can tamper with its own state but cannot widen the manifest; control token reachable).
- [ ] Roadmap: mark H7b done with PRs; move H4 dependency to H10 only if appropriate (H4 can now use per-turn deny defaults); update follow-ups (close any fixed, add new).
- [ ] Run all checks incl. gated; regenerate docs.
- [ ] Commit `docs: document per-turn capabilities`.

---

## Self-Review

**Spec coverage:** API/validation/threading → Task 1; control plane → Task 2; enforcement → Task 3; wiring/retry → Task 4; gated/docs/roadmap → Task 5. Narrow-only, path space, shell, no-network, embedded rejection → Tasks 1/3/5.

**Placeholder scan:** No TBD/TODO.

**Review Focus coverage:** widening → Tasks 1/3; empty sets/typos → Tasks 1/3; path crossing/containment → Task 4 (`mapCapabilityRoot`) and Task 3 (guard); control auth/readiness → Task 2; retries/stale caps → Task 4; embedded rejection → Task 1; set/clear/guard malformed → Tasks 3/4.
