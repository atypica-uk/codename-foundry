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

Foundation only. Multi-agent orchestration, the agent library, and interfaces
(CLI/UI) are separate, later layers built on this core.
