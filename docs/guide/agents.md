# Agents

An **agent** is a declarative descriptor — identity, prompt, model, and
capabilities — created with `defineAgent`. The descriptor is validated on
construction and later compiled into an OpenCode agent by the runtime.

## `defineAgent` fields

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | `string` | yes | Stable identifier. Must match `^[a-z0-9][a-z0-9-]*$` (lowercase letters, digits, and hyphens; must start with a letter or digit). |
| `description` | `string` | yes | Short, human-readable summary of what the agent does. |
| `system` | `string` | yes | The system prompt. In markdown agents this is the file body. |
| `name` | `string` | no | Display name. Defaults to `id` when omitted. |
| `model` | `ModelRef` | no | A `{ tier }` alias or an explicit `{ providerID, modelID }`. Falls back to the policy's `defaultTier` when omitted. |
| `tools` | `string[]` | no | Per-agent allowlist of tool names. Omit to expose the host's full tool set. |
| `permissions` | `PermissionRule[]` | no | Explicit `{ action, resource, effect }` rules. Omit for allow-all. |
| `mode` | `"primary" \| "subagent"` | no | OpenCode agent mode. Defaults to `"primary"`. |
| `temperature` | `number` | no | Sampling temperature, `0`–`2`. |
| `maxTokens` | `number` | no | Positive integer output-token cap. |
| `metadata` | `Record<string, unknown>` | no | Free-form metadata carried on the descriptor. |

Invalid input throws a `FoundryError` with code `INVALID_DESCRIPTOR`.

## Authoring agents as markdown

Instead of inlining descriptors, you can keep each agent in a `.md` file with
YAML frontmatter for the structured fields and the file body as `system`:

```md
---
id: architect
description: Turns an idea into a design plan
model: { tier: powerful }
tools: [read, grep, glob]
---

You are the Architect. Given an idea, produce a design plan.
```

Load a directory of them with `loadAgents("./agents")`, or hand the directory
straight to `createFoundry`, which calls `loadAgents` for you:

```ts
import { createFoundry, loadAgents } from "@foundry/core";

const agents = await loadAgents("./agents");
const foundry = await createFoundry({ modelPolicy, agents });

// equivalent — createFoundry accepts a directory path
const foundryFromDir = await createFoundry({ modelPolicy, agents: "./agents" });
```

Files are read in sorted order and the resulting descriptors are sorted by `id`.

## Model tiers vs explicit refs

An agent's `model` is a `ModelRef`, which is either:

- `{ tier: "fast" | "balanced" | "powerful" }` — resolved through the active
  `ModelPolicy`, or
- `{ providerID, modelID }` — an explicit provider/model pair that bypasses the
  policy.

When `model` is omitted, the policy's `defaultTier` applies. A tier holds one
model or an ordered, non-empty list of fallbacks. `resolveModels(ref, policy)`
returns the whole ordered list, while `resolveModel(ref, policy)` keeps its
signature and returns the first entry:

```ts
import { defineModelPolicy, resolveModel, resolveModels } from "@foundry/core";

const modelPolicy = defineModelPolicy({
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: [
      { providerID: "anthropic", modelID: "claude-sonnet-4" },
      { providerID: "openrouter", modelID: "some/model" },
    ],
    powerful: { providerID: "openrouter", modelID: "some/model" },
  },
  defaultTier: "balanced",
});

resolveModels({ tier: "balanced" }, modelPolicy); // both balanced models, in order
resolveModel({ tier: "balanced" }, modelPolicy);  // { providerID: "anthropic", modelID: "claude-sonnet-4" }
resolveModel(undefined, modelPolicy);             // the default tier's first model
```

An agent that targets a tier inherits the tier's order: a run tries the listed
models in sequence when one is unavailable. Explicit `{ providerID, modelID }`
overrides bypass the policy, but the first-run model check still validates them
against the host's model list. See [Runtime: retries and
fallback](runtime.md#retries-and-fallback).

Tiers let the same agent definition target different providers across
environments by swapping the policy, rather than editing every agent.

## Tools

`tools` is a per-agent allowlist that scopes which tools the agent may call. The
OpenCode host's built-in tool names are:

| Tool | Purpose |
| --- | --- |
| `read` | Read a file's contents. |
| `grep` | Search file contents with a pattern. |
| `glob` | Find files by path pattern. |
| `write` | Create or overwrite a file. |
| `edit` | Apply a targeted edit to a file. |
| `shell` | Run a shell command. |
| `patch` | Apply a patch to files. |
| `webfetch` | Fetch a URL. |
| `websearch` | Search the web. |

When an agent lists `tools`, the runtime removes every other tool from that
agent's context, so the allowlist is the agent's entire capability surface; in
isolated mode, per-turn capabilities can narrow it further for a run or step
(see [Runtime](runtime.md#per-turn-capabilities)):

```ts
const reader = defineAgent({
  id: "reader",
  description: "Read-only investigator",
  system: "Inspect the codebase and report findings.",
  tools: ["read", "grep", "glob"],
});
```

Omit `tools` to leave the host's full tool set available. Only grant `write`,
`edit`, `shell`, and `patch` to agents that are meant to change the workspace —
read-only agents should stop at `read`/`grep`/`glob`.

## Permissions

Each `PermissionRule` is `{ action, resource, effect }`, where `effect` is one of
`"allow"`, `"deny"`, or `"ask"`. When an agent omits `permissions` (or supplies
an empty list), the runtime defaults to a single allow-all rule
(`{ action: "*", resource: "*", effect: "allow" }`) so headless runs don't block
on an approval prompt. Supply a **complete** rule set to narrow that (every
action the agent's tools can use must be covered):

OpenCode treats any action/resource **not matched** by an explicit rule as
`ask`. Foundry exposes no way to answer a permission request, so in a headless
run an `ask` blocks indefinitely. Supply either no rules (allow-all) or a
**complete** rule set; a partial list is a hang risk, not deny-by-default.

In `client` mode the bridge is not installed, so the local agent's `tools` and
`permissions` are ignored; configure them on the remote OpenCode server.

```ts
const locked = defineAgent({
  id: "locked",
  description: "Read-only reviewer",
  system: "Review the code and report issues.",
  tools: ["read", "grep", "glob"],
  permissions: [
    { action: "read", resource: "*", effect: "allow" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
  ],
});
```

The tool allowlist and the permission rules are complementary: the allowlist
decides which tools exist for the agent, and permissions decide whether a given
action is `allow`ed, `deny`ed, or requires an `ask`.

## See also

- [API reference: `defineAgent`](../api/functions/defineAgent.md)
- [API reference: `AgentDescriptor`](../api/type-aliases/AgentDescriptor.md)
- [API reference: `PermissionRule`](../api/type-aliases/PermissionRule.md)
