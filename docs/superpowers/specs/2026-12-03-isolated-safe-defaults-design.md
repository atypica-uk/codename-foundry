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
(`read`, `write`, `edit`, `glob`, `grep`, `shell`). OpenCode treats an
unmatched action as `ask`, and Foundry has no way to answer, so a partial
explicit rule set can hang a headless run.

This change makes isolated mode safe by default: **an agent may use exactly the
tools it declared, and anything unmatched is denied, never asked.**
Embedded keeps its allow-all dev trade-off (documented in H5); client uses the
remote server's permissions.

## 2. Goals

- In isolated mode, an omitted `permissions` list defaults to allow rules for
  the agent's **effective tool allowlist**, not `*`.
- An omitted `tools` list means no tools in isolated mode (deny-all).
- Any remaining `ask` at the isolated guard is denied with a clear message
  (already implemented in H7a; this change relies on it).
- Explicit `permissions` keep working, including partial lists: unmatched
  actions are denied rather than hanging.
- Reference agents (`tools: [...]`) keep the same effective capabilities
  without adding permission boilerplate.
- Per-turn capabilities still narrow the result further.

## 3. Non-Goals

- Changing embedded/client defaults. Embedded remains allow-all so headless
  dev runs do not hang; H5 documents the trade-off. Client permissions belong
  to the remote OpenCode server.
- A host-side permission-answering bridge (the "ask" alternative). It is a
  larger, interactive feature.
- Changing the tool allowlist ceiling (`PHASE1_SAFE_TOOLS`) or re-allowing
  `patch`, `task`, `webfetch`, etc.
- Removing shell access. The container remains the boundary; the shell
  deny-list stays best-effort.
- A changelog or migration tool; the guide and PR describe the one breaking
  change for agents that declare neither `tools` nor `permissions`.

## 4. Approaches

1. **Declared tools are the permission surface (chosen).** Derive allow rules
   for the effective tools; no `tools` means no tools; deny the rest.
2. **Strict deny-all.** Omitted `permissions` denies everything; every isolated
   agent must write a complete rule set. Safest and most literal, but breaks
   existing agents and adds boilerplate.
3. **Ask bridge.** Add a host callback for permission requests and deny when
   nobody answers. Enables interactive approvals, but much more work and still
   defaults to deny.

## 5. Design

### Isolated manifest

`normalizePermissions(agent, allow)`:

- If `agent.permissions` is non-empty, use it, mapping `ask` to `deny` (as
  today).
- Otherwise, derive one allow rule per **effective** allowed tool:
  `{ action: permissionAction(tool), resource: "*", effect: "allow" }`.
- Otherwise (no tools), return `[{ action: "*", resource: "*", effect: "deny" }]`.

`permissionAction(tool)` maps the tool name to OpenCode's permission action:
`write` and `edit` share the `edit` action; every other phase-1 tool uses its
own name (`read`, `glob`, `grep`, `shell`). Rules are deduplicated by action.

`allowlist(agent)`: the requested tools no longer fall back to
`PHASE1_DEFAULT_TOOLS`; an omitted `tools` list yields an empty allowlist.
`PHASE1_SAFE_TOOLS` remains the ceiling, and denied tools are still not granted.

The generated OpenCode config receives these permissions unchanged. The guard's
tool allowlist still decides which tools exist; the permission layer now
matches it instead of allowing everything.

### Guard

The isolated guard already turns `ask` into `deny` with a clear message
(`enforcePermission`, added in H7a). This change relies on that existing
behaviour: once the manifest stops emitting allow-all, unmatched actions reach
the guard as `ask` and are denied. The guard needs no code change; its existing
`ask` test continues to pin the safety net.

### Modes

- **Isolated:** the new default and `ask`-deny.
- **Embedded:** unchanged allow-all default; the guide says so loudly.
- **Client:** unchanged; the remote server's permissions apply.

### Compatibility

Agents that declare `tools` (the reference architect, engineer and reviewer)
keep the same effective tools. An agent that declares neither `tools` nor
`permissions` loses all tools in isolated mode; that is the intended safe
default and is documented as a breaking change for that configuration.

## 6. Testing

- Manifest: omitted permissions + tools → per-tool allows (with `write`→`edit`
  dedupe); omitted both → deny-all and an empty allowlist; explicit rules keep
  `ask`→`deny`; denied tools are not granted; wildcard tools still rejected;
  `patch`/`task` never appear.
- Guard: the existing `ask`→deny test still passes; explicit deny stays; allow
  stays; path and capability narrowing still wins; the generated config
  matches the derived rules.
- Gated isolated: an agent declaring only `read` cannot `write` and does not
  hang; an explicit partial rule set denies the unmatched action; an agent
  with `tools` and no `permissions` still works.
- Embedded: the bridge default remains allow-all (a test documents the
  trade-off).
- Docs: agents guide default table, runtime mode section, threat model /
  SECURITY update, roadmap H4 done.

## 7. Decisions

- Isolated defaults derive from declared tools; no declaration means no tools.
- Unmatched and `ask` become deny in isolated, never a hang.
- Reference agents need no changes; the effective capability is unchanged.
- Embedded allow-all stays, loudly documented; client is the server's policy.
- No ask bridge in this change.
