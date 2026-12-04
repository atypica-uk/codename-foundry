# Isolated Safe Defaults — Addendum

**Date:** 2026-12-04
**Status:** Implemented
**Amends:** [2026-12-03 isolated safe defaults design](2026-12-03-isolated-safe-defaults-design.md)
**Roadmap item:** H4

This addendum records what the gated proof changed. The original design is left
as written.

## Deny-all base

The original design assumed an unmatched action would reach the guard as `ask`
and be denied there. The gated isolated test showed that OpenCode's built-in
agent default prepends `{ action: "*", resource: "*", effect: "allow" }` to the
configured permissions, and its permission policy uses last-match-wins. With
only derived or explicit allow rules after that default, an unmatched action
still evaluated to `allow`: a partial `read` rule, for example, let the `write`
tool through.

The isolated manifest therefore prepends an explicit
`{ action: "*", resource: "*", effect: "deny" }` base to every configured
agent's permission list. When an explicit list already starts with that exact
rule, the base is not duplicated. Derived or explicit allow rules follow it and
win for their actions; session permission rules are applied later by OpenCode
and can only narrow or overlay them. Per-turn capabilities are enforced
separately by the guard and only narrow the result further. The guard still
rewrites any remaining `ask` to `deny`.

## No-tools gated case

The design's testing section says "no `tools` denies a read". The gated test
reuses the existing write step (`CAPS_STEP=readonly`), which attempts a write.
An omitted `tools` allowlist denies either action because the allowlist is
empty; the assertion is that the write is denied and the run terminates, not
that a read specifically was attempted.
