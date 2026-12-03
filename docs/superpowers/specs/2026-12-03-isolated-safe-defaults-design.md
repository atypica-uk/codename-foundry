# Isolated Safe Defaults — Design

**Date:** 2026-12-03
**Status:** Proposed
**Roadmap item:** H4
**Source:** issue #28 (Before going public)

---

## 1. Intent

An agent that omits `permissions` currently gets a single allow-all rule in
both the embedded bridge and the isolated manifest. In isolated mode that means
the permission layer never denies anything; only the tool allowlist narrows the
surface, and an agent that also omits `tools` gets the full safe set
(`read`, `write`, `edit`, `glob`, `grep`, `shell`).

This change makes isolated mode safe by default: **an agent may use exactly the
tools it declared, and anything unmatched is denied.** The isolated guard
already turns an `ask` into a deny (H7a), so unmatched actions cannot hang. The
hang risk remains only in embedded/client, where the bridge still defaults to
allow-all; H5 documents that dev trade-off.

## 2. Goals

- In isolated mode, an omitted `permissions` list defaults to allow rules for
  the agent's **effective tool allowlist**, not `*`.
- An omitted `tools` list means no executable tools in isolated mode.
- Explicit permission actions are normalized to OpenCode's action names:
  `write` → `edit` (there is no native `write` action). This applies in both
  isolated and embedded, so an explicit `write` rule is no longer ignored.
- `permissions: []` is treated as "no explicit rules" and follows the default
  (identical to omitting it).
- Any remaining `ask` at the isolated guard is denied with a clear message
  (already implemented; this change relies on it).
- Reference agents (`tools: [...]`) keep the same effective capabilities
  without adding permission boilerplate.
- Per-turn capabilities still narrow the result further.

## 3. Non-Goals

- Changing the embedded default from allow-all. Embedded remains permissive so
  headless dev runs do not hang; H5 documents the trade-off. Client
  permissions belong to the remote OpenCode server.
- A host-side permission-answering bridge (the "ask" alternative). It is a
  larger, interactive feature.
- Changing the tool allowlist ceiling (`PHASE1_SAFE_TOOLS`) or re-allowing
  `patch`, `task`, `webfetch`, etc.
- Removing shell access. The container remains the boundary; the shell
  deny-list stays best-effort.
- Making undeclared tools invisible to the model. The guard denies their
  execution; the model may still see the tool list.
- A changelog or migration tool; the guide and PR describe the breaking
  configurations.

## 4. Approaches

1. **Declared tools are the permission surface (chosen).** Derive allow rules
   for the effective tools; no `tools` means no executable tools; deny the
   rest.
2. **Strict deny-all.** Omitted `permissions` denies everything; every isolated
   agent must write a complete rule set. Safest and most literal, but breaks
   existing agents and adds boilerplate.
3. **Ask bridge.** Add a host callback for permission requests and deny when
   nobody answers. Enables interactive approvals, but much more work and still
   defaults to deny.

## 5. Design

### Permission actions

OpenCode's native permission actions are `read`, `edit`, `glob`, `grep`,
`shell` (and others such as `subagent`, `webfetch`). There is no `write`
action: the write tool is governed by `edit`. A shared helper in
`src/descriptors/permission.ts`:

```ts
permissionAction("write") === "edit";
permissionAction(other) === other;
normalizePermissionRules(rules) // maps action, preserves resource/effect
```

Explicit rules in both the isolated manifest and the embedded bridge are
normalized with it. This fixes the existing silent ignore of `write` rules.

### Isolated manifest

`normalizePermissions(agent, allow)`:

- If `agent.permissions` is non-empty, use the normalized rules, mapping `ask`
  to `deny` (as today).
- Otherwise, derive one allow rule per **effective** allowed tool:
  `{ action: permissionAction(tool), resource: "*", effect: "allow" }`,
  deduplicated by action.
- Otherwise (no tools), return `[{ action: "*", resource: "*", effect: "deny" }]`.

`allowlist(agent)`: the requested tools no longer fall back to
`PHASE1_DEFAULT_TOOLS`; an omitted or empty `tools` list yields an empty
allowlist. `PHASE1_SAFE_TOOLS` remains the ceiling, and denied tools are still
not granted. `PHASE1_DEFAULT_TOOLS` is removed.

The generated OpenCode config receives these permissions unchanged. The guard
denies execution of any tool outside the allowlist; undeclared tools are still
visible to the model but cannot run.

If an agent supplies explicit permissions but no `tools`, the explicit rules
are preserved (so the permission config is not deny-all), but the empty tool
allowlist means nothing can execute. The effective surface is deny-all; the
permission rules are kept for clarity.

### Guard

The isolated guard already turns `ask` into `deny` with a clear message
(`enforcePermission`, added in H7a). This change relies on that existing
behaviour: once the manifest stops emitting allow-all, unmatched actions reach
the guard as `ask` and are denied. The guard needs no code change; its existing
`ask` test continues to pin the safety net.

### Modes

- **Isolated:** the new default and `ask`-deny.
- **Embedded:** still allow-all; explicit actions are normalized (bug fix), but
  `ask` remains and can hang if an agent supplies a partial list. The guide
  says so loudly.
- **Client:** unchanged; the remote server's permissions apply.

### Compatibility

- Agents that declare `tools` (the reference architect, engineer and reviewer)
  keep the same effective tools. `engineer`'s `patch` was already denied in
  isolated and stays denied.
- **Any** agent that omits `tools` loses all executable tools in isolated
  mode, even if it declares `permissions` (the empty allowlist wins).
- `permissions: []` now follows the default instead of allow-all.
- An explicit `{ action: "write" }` rule now works (mapped to `edit`); before,
  it was silently ignored. This is a bug fix in both modes.
- Embedded's allow-all default and `ask` behaviour are unchanged.

## 6. Testing

- Manifest: omitted permissions + tools → per-tool allows; `tools: ["write"]`
  → an `edit` allow; `["write","edit"]` → one `edit`; omitted both → empty
  allowlist and deny-all; explicit `write` → `edit`; explicit `ask` → deny;
  `permissions: []` with and without tools; denied tools not granted; wildcard
  tools rejected; no `patch`/`task`.
- Bridge: explicit `write` is normalized to `edit`; the allow-all default is
  unchanged; a test documents the embedded trade-off.
- Config file: generated permissions match the derived/normalized rules.
- Gated isolated: an agent with `tools` and no permissions works; a partial
  explicit list denies the unmatched write without hanging; no `tools` denies
  a read; explicit `write` is honoured through the `edit` action.
- Guard: the existing `ask`→deny test still passes; path/capability narrowing
  still wins.
- Docs: agents guide (the `tools` and `permissions` rows/paragraphs), runtime
  mode section, threat model / SECURITY, FUP-11 disposition, roadmap H4 and
  the release checkbox.

## 7. Decisions

- Isolated defaults derive from declared tools; no declaration means no
  executable tools.
- Explicit permission actions are normalized (`write`→`edit`) in both modes.
- `permissions: []` is treated as omitted.
- Unmatched and `ask` become deny in isolated, never a hang.
- Reference agents need no changes; the effective capability is unchanged.
- Embedded allow-all stays, loudly documented; client is the server's policy.
- No ask bridge in this change.
