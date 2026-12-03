# Isolated Safe Defaults Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make isolated mode grant exactly the tools an agent declared and deny everything else, instead of defaulting to allow-all.

**Architecture:** Derive the isolated agent's default permission rules from its effective tool allowlist; normalize explicit permission actions (`write` → `edit`) in both modes; an omitted `tools` list yields no executable tools. The existing guard already turns unmatched `ask` into `deny`. Embedded/client defaults are unchanged.

**Tech Stack:** TypeScript, Vitest, OpenCode permission actions, mise, Docker.

**Spec:** `docs/superpowers/specs/2026-12-03-isolated-safe-defaults-design.md`

**Delivery:** two tasks (permission normalization + manifest default, then gated + docs).

## Global Constraints

- Isolated only for the default. Embedded keeps allow-all; client uses the remote server's permissions.
- OpenCode has no `write` permission action; map `write` to `edit` for **explicit and derived** rules, in both the isolated manifest and the embedded bridge.
- An omitted or empty (`[]`) `permissions` list derives allow rules from the **effective** tool allowlist (after phase-1 denials), not `*`.
- An omitted or empty `tools` list means no executable tools in isolated; permissions are deny-all when no explicit rules.
- If explicit permissions are supplied with no tools, preserve them but the empty allowlist still denies execution.
- Explicit `permissions` are honoured (and action-normalized); `ask` maps to `deny` as today. The guard already denies unmatched `ask`.
- Phase-1 denied tools (`patch`, `task`, `webfetch`, …) are never granted; wildcard `tools` is still rejected.
- Per-turn capabilities still narrow the result.
- Reference agents (which declare `tools`) keep the same effective capabilities.
- No comments beyond JSDoc; no new deps; every task ends with the full named checks.

## Review Focus

- An agent with `tools: ["write"]` and no permissions gets an `edit` allow; `["write","edit"]` gets exactly one `edit`.
- An agent with no tools gets an empty allowlist and deny-all permissions (or preserved explicit rules that cannot execute).
- `permissions: []` follows the default instead of allow-all.
- A partial explicit list cannot hang: unmatched actions are `ask`, and the guard denies them.
- Explicit `{ action: "write" }` now works (mapped to `edit`) in isolated and embedded; it was silently ignored before.
- Embedded's allow-all default is unchanged and documented.

---

### Task 1: Normalize permission actions and derive isolated defaults

**Files:**
- Modify: `src/descriptors/permission.ts`, `src/bridge/plugin.ts`, `src/runtime/isolated/manifest.ts`
- Test: `test/runtime/isolated/manifest.test.ts`, `test/runtime/isolated/configFile.test.ts`, `test/bridge/plugin.test.ts`

**Interfaces:**
- `permissionAction(action: string): string` — `write` → `edit`; otherwise the action.
- `normalizePermissionRules(rules: readonly PermissionRule[]): PermissionRule[]` — maps `action`, preserves `resource`/`effect`.
- `normalizePermissions(agent, allow)` in the isolated manifest:
  - non-empty `agent.permissions` → `normalizePermissionRules(...)` with `ask` → `deny`;
  - else `allow` non-empty → one `{ action: permissionAction(tool), resource: "*", effect: "allow" }` per distinct action;
  - else `[{ action: "*", resource: "*", effect: "deny" }]`.
- `allowlist(agent)`: `agent.tools ?? []` (no `PHASE1_DEFAULT_TOOLS`); remove the constant.
- `buildManifest` computes the allowlist once and passes `tools.allow` to `normalizePermissions`.
- The bridge's `toOpenCodeAgent` normalizes explicit rules with `normalizePermissionRules` and keeps its allow-all default.

- [ ] **Step 1: Write failing tests**:
  - `manifest.test.ts`: default (no tools/permissions) → `allow: []`, deny includes phase-1 denials, permissions deny-all; `tools: ["read","write","edit","shell"]` → read/edit/shell (one `edit`); `tools: ["write"]` → `edit`; `tools: ["write","edit"]` → one `edit`; `tools: ["read","patch"]` → patch in deny, not allow; explicit `write` → `edit`; explicit `ask` → deny; `permissions: []` with and without tools; wildcard tools rejected.
  - `configFile.test.ts`: an agent with tools and no permissions emits the derived/normalized rules; existing `write` fixtures expect `edit`.
  - `plugin.test.ts` (bridge): explicit `write` is normalized to `edit`; the allow-all default is unchanged.
  - Update the existing default-manifest test (`manifest.test.ts:45-57`) and the `configFile.test.ts` architect fixture that expect allow-all.
- [ ] **Step 2: Run** `mise run test -- test/runtime/isolated/manifest.test.ts test/runtime/isolated/configFile.test.ts test/bridge/plugin.test.ts`; expect failures.
- [ ] **Step 3: Implement** the helper, bridge normalization and manifest changes.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run typecheck-isolated && mise run build && mise run test-examples && mise run docs-check`.
- [ ] **Step 5: Commit** `feat: derive isolated permissions from declared tools`.

---

### Task 2: Gated proof, guides, threat model, roadmap, FUP-11

**Files:**
- Modify: `test/integration/isolated.test.ts`, `test/integration/isolated-capabilities-stub-provider.mjs` (only if a new step is needed)
- Modify: `docs/guide/agents.md`, `docs/guide/runtime.md`, `docs/security/threat-model.md`, `SECURITY.md` if needed, `docs/roadmap.md`, `docs/isolated-executor-followups.md`

- [ ] Gated isolated, reusing the capabilities stub and its `CAPS_STEP` markers:
  - an agent declaring `tools: ["read","write","edit","shell","glob","grep"]` and no `permissions` still completes (`CAPS_STEP=baseline` writes, the read-only step is denied only by its capability set);
  - a new agent `partial` with `tools: ["read","write"]` and `permissions: [{ action: "read", resource: "*", effect: "allow" }]` runs `CAPS_STEP=baseline`; the write is denied without hanging and the run terminates cleanly;
  - a new agent `nodefault` with no `tools` and no `permissions` gets a write denied (reuse the existing `CAPS_STEP=readonly` step, which already attempts a write), and the run terminates;
  - an agent with an explicit `{ action: "write", resource: "*", effect: "allow" }` and `tools: ["write"]` can write (proves the `write`→`edit` normalization).
  Keep the existing tests and teardown; add agents/steps as needed to the existing capabilities block.
- [ ] Docs:
  - `docs/guide/agents.md`: update the `tools` row ("Omit to expose the host's full tool set" only in embedded/client; isolated requires `tools`), the "Omit `tools`…" paragraph, and the permissions section: mode table, `permissions: []`, `write`→`edit`, unmatched/`ask` deny in isolated, embedded allow-all/`ask` trade-off, client server policy.
  - `docs/guide/runtime.md`: isolated posture, "not visible vs cannot execute", the default tool-set change, and the breaking configurations.
  - `docs/security/threat-model.md` + `SECURITY.md`: isolated default is deny-by-declaration; embedded allow-all; the guard denies unmatched `ask`.
  - `docs/isolated-executor-followups.md`: close/move **FUP-11** (empty permissions = allow-all) into a Done/Closed section with the H4 PR; do not leave it stale.
  - `docs/roadmap.md`: H4 Done with the PR number (fill after opening); check the "Safe defaults shipped (H4)" release box; note the reference agents are unchanged.
- [ ] Run `mise run test && mise run typecheck && mise run typecheck-isolated && mise run build && mise run test-examples && mise run docs-check` and `mise run test-isolated-integration`; regenerate docs.
- [ ] Commit `test+docs: prove and document safe isolated defaults`.

---

## Self-Review

**Spec coverage:** permission normalization (explicit + derived), tool default, empty-list semantics → Task 1; gated/docs/threat model/FUP-11/roadmap → Task 2.

**Placeholder scan:** The roadmap PR number is filled after the PR opens; no other TBD/TODO.

**Review Focus coverage:** write-only/dedupe → Task 1; no tools/empty permissions → Task 1; partial list/`ask` → Task 1/2; explicit `write` → Task 1/2; embedded unchanged → Task 1/2; reference agents → Task 2 gated.
