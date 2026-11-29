# @foundry/core

Fundamental primitives for defining and running LLM agents on top of the
[OpenCode SDK](https://opencode.ai/docs/sdk/).

The shared core of the foundry software factory: provider-agnostic agents,
a tool registry, and a thin runtime — reused by every agent we build.

## Install

```sh
pnpm add @foundry/core @opencode/sdk
```

## Define an agent (code)

```ts
import { defineAgent, defineModelPolicy, createFoundry } from "@foundry/core";

const modelPolicy = defineModelPolicy({
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "some/model" },
  },
  defaultTier: "balanced",
});

const architect = defineAgent({
  id: "architect",
  description: "Turns an idea into a design plan",
  system: "You are the Architect.",
  model: { tier: "powerful" },
  tools: ["read", "grep", "glob"],
});

const foundry = await createFoundry({ modelPolicy, agents: [architect] });

const result = await foundry.run("architect", { prompt: "Design a CLI todo app" });
console.log(result.output);

await foundry.close();
```

### Permissions

An agent's `tools` list scopes which tools it can use. If an agent omits
`permissions` (or supplies an empty list), the bridge defaults to a single
allow-all rule so headless runs don't block on an approval prompt. Supply
explicit `permissions` to deny or ask for specific actions:

```ts
const locked = defineAgent({
  id: "locked",
  description: "Read-only agent",
  system: "You are a reviewer.",
  tools: ["read", "grep", "glob"],
  permissions: [{ action: "read", resource: "*", effect: "allow" }],
});
```

## Or author agents as markdown

```md
---
id: architect
description: Turns an idea into a design plan
model: { tier: powerful }
tools: [read, grep, glob]
---

You are the Architect. Given an idea, produce a design plan.
```

```ts
const foundry = await createFoundry({ modelPolicy, agents: "./agents" });
```

## Streaming

```ts
for await (const event of foundry.stream("architect", { prompt: "Design a CLI todo app" })) {
  if (event.type === "text.delta") process.stdout.write(event.text);
}
```

## Status

The core is the shared foundation. This repo also ships a reference agent library
(see below); multi-agent orchestration is available, and interfaces (CLI/UI),
persistence, and evals are later layers.

## Agent library (reference factory)

The repo ships a reference agent library in `agents/` — Architect, Engineer, and
Reviewer — and a runnable factory script in `examples/factory.ts` that runs them as
a workflow (Architect → Engineer → Reviewer). The Engineer is the only agent with
write tools.

The factory runs Architect → Engineer → a review loop: the Reviewer reviews and the
Engineer fixes, repeating (up to 3 times) until the Reviewer reports `STATUS: CLEAN`.

```sh
mise run build
mise run factory -- /tmp/my-project "Build a CLI todo app"
```

The script defaults to OpenRouter's `deepseek/deepseek-v4.1-flash`; override with
`FOUNDRY_PROVIDER` and `FOUNDRY_MODEL`. It requires an OpenRouter key (see the
integration-test key resolution below) and is intended to run against the target
directory you pass it.

## Development

```sh
mise install          # node + pnpm
mise run test         # unit tests (offline, no secrets)
mise run typecheck
mise run build
```

### Integration tests (opt-in, calls a real model)

`test/integration/` boots the real embedded OpenCode host and runs an agent
against OpenRouter (`deepseek/deepseek-v4.1-flash`). It is **excluded from
`mise run test`** and only runs when opted in with a key available:

```sh
mise run test-integration        # sets FOUNDRY_INTEGRATION=1
```

The key is resolved in this order:

1. `OPENROUTER_API_KEY` environment variable
2. `.env` in the repo root (git-ignored — copy `.env.example`)
3. `~/.local/share/opencode/auth.json` (your existing OpenCode login)

Without a key (or without `FOUNDRY_INTEGRATION=1`) the tests skip cleanly. In CI,
provide `OPENROUTER_API_KEY` from repository secrets. Keys are never logged or
committed.
