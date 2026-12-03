# Isolated Safe Defaults Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make isolated mode grant exactly the tools an agent declared and deny everything else, instead of defaulting to allow-all.

**Architecture:** Derive the isolated agent's default permission rules from its effective tool allowlist (`write` maps to OpenCode's `edit` action); an omitted `tools` list yields no tools and a deny-all permission rule. The existing guard already turns unmatched `ask` into `deny`, so no guard code changes. Embedded/client are unchanged.

**Tech Stack:** TypeScript, Vitest, OpenCode permission actions, mise, Docker.

**Spec:** `docs/superpowers/specs/2026-12-03-isolated-safe-defaults-design.md`

**Delivery:** two tasks (manifest default, then gated + docs).

## Global Constraints

- Isolated only. Embedded keeps the allow-all default; client uses the remote server's permissions.
- An omitted `permissions` list derives allow rules from the **effective** tool allowlist (after phase-1 denials), not `*`.
- An omitted `tools` list means no tools in isolated; permissions are deny-all.
- `write` and `edit` share OpenCode's `edit` action; deduplicate by action.
- Explicit `permissions` are honoured; `ask` maps to `deny` as today. The guard already denies unmatched `ask`.
- Phase-1 denied tools (`patch`, `task`, `webfetch`, …) are never granted; wildcard `tools` is still rejected.
- Per-turn capabilities still narrow the result.
- Reference agents (which declare `tools`) keep the same effective capabilities.
- No comments beyond JSDoc; no new deps; every task ends with its named checks.

## Review Focus

- An agent with `tools: ["read", "write", "edit", "shell"]` and no permissions gets read/edit/shell allows (write deduped into edit), nothing else.
- An agent with no `tools` gets an empty allowlist and deny-all permissions.
- A partial explicit permission list cannot hang: unmatched actions are `ask`, and the guard denies them.
- `patch`/`task`/network tools never gain permission through derivation.
- Embedded's allow-all default is unchanged and documented.
- The reference agents' isolated behaviour is unchanged.

---

### Task 1: Derive isolated permissions from declared tools

**Files:**
- Modify: `src/runtime/isolated/manifest.ts`
- Test: `test/runtime/isolated/manifest.test.ts`, `test/runtime/isolated/configFile.test.ts`

**Interfaces:**
- `permissionAction(tool: string): string` — `write` → `edit`; otherwise the tool name.
- `normalizePermissions(agent: AgentDescriptor, allow: readonly string[]): PermissionRule[]`:
  - non-empty `agent.permissions` → use them with `ask` → `deny`;
  - else `allow` non-empty → one `{ action: permissionAction(tool), resource: "*", effect: "allow" }` per distinct action;
  - else `[{ action: "*", resource: "*", effect: "deny" }]`.
- `allowlist(agent)`: `agent.tools ?? []` (no `PHASE1_DEFAULT_TOOLS` fallback). Remove the now-unused `PHASE1_DEFAULT_TOOLS` constant.
- `buildManifest` computes the allowlist once and passes `tools.allow` to `normalizePermissions`.

- [ ] **Step 1: Write failing tests** in `manifest.test.ts`:
  - default (no `tools`, no `permissions`) → `allow: []`, deny includes phase-1 denials, permissions `[{ action: "*", resource: "*", effect: "deny" }]`;
  - `tools: ["read","write","edit","shell"]` no permissions → read/edit/shell allows with `edit` deduped (no `write` action);
  - `tools: ["read","patch"]` → `patch` in deny, not in allow, and no `patch` permission;
  - explicit permissions with `ask` → unchanged `deny` coercion;
  - wildcard `tools` still rejected;
  - `configFile.test.ts`: generated agent permissions match the derived rules for an agent with tools and no permissions.
- [ ] **Step 2: Run** `mise run test -- test/runtime/isolated/manifest.test.ts test/runtime/isolated/configFile.test.ts`; expect failures.
- [ ] **Step 3: Implement** the manifest changes.
- [ ] **Step 4: Run** `mise run test && mise run typecheck && mise run typecheck-isolated && mise run docs-check`.
- [ ] **Step 5: Commit** `feat(isolated): derive default permissions from declared tools`.

---

### Task 2: Gated proof, guides, threat model, roadmap

**Files:**
- Modify: `test/integration/isolated.test.ts`
- Modify: `docs/guide/agents.md`, `docs/guide/runtime.md`, `docs/security/threat-model.md`, `SECURITY.md` if needed, `docs/roadmap.md`

- [ ] Gated isolated:
  - an agent declaring `tools: ["read","write","edit","shell","glob","grep"]` and no `permissions` still completes normally (the capabilities agent already covers much of this; add an explicit default-permission case);
  - an agent declaring `tools: ["read","write"]` with a **partial** explicit permissions list (`read` only) does not hang: the write is denied and the run completes/fails cleanly;
  - an agent declaring neither `tools` nor `permissions` gets no tools (a read or write is denied).
  Keep the existing tests and teardown.
- [ ] Docs:
  - `docs/guide/agents.md`: replace the allow-all default text with the mode table — isolated derives from `tools` (no tools = none), explicit rules are honoured and unmatched/`ask` deny, embedded keeps allow-all, client uses the server. Update the read-only example if needed.
  - `docs/guide/runtime.md`: isolated permission posture and the one breaking configuration.
  - `docs/security/threat-model.md` + `SECURITY.md`: isolated default is deny-by-declaration; embedded allow-all trade-off; the guard denies unmatched `ask`.
  - `docs/roadmap.md`: H4 Done with the PR number (placeholder until opened); note the reference agents are unchanged.
- [ ] Run `mise run test && mise run typecheck && mise run typecheck-isolated && mise run build && mise run test-examples && mise run docs-check` and `mise run test-isolated-integration`; regenerate docs.
- [ ] Commit `test+docs: prove and document safe isolated defaults`.

---

## Self-Review

**Spec coverage:** manifest derivation/tool default → Task 1; gated/docs/threat model/roadmap → Task 2.

**Placeholder scan:** No TBD/TODO.

**Review Focus coverage:** derived rules → Task 1 tests; no tools → Task 1; partial explicit list/`ask` denial → Task 1/2; denied tools → Task 1; embedded unchanged → Task 2 docs; reference agents → Task 2 gated.
