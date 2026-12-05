# Getting started

`@atypica/foundry` is the shared foundation for defining and running LLM agents on
top of the [OpenCode SDK](https://opencode.ai/docs/sdk/). You describe agents and
workflows declaratively; the runtime boots an embedded OpenCode host, wires your
model policy and tools into it, and exposes a small streaming API.

## Requirements

- **Node ≥ 24.** The runtime uses the SDK's `await using` support, so older Node
  releases are not supported.

## Install

```sh
npm install @atypica/foundry @opencode/sdk
```

## A minimal agent

An agent is a declarative descriptor: an identity, a system prompt, a model
reference, and the tools it may use. A `ModelPolicy` maps the three capability
tiers (`fast`, `balanced`, `powerful`) to concrete provider/models so agents can
refer to a tier instead of a hard-coded model. Each tier accepts a single model
or an ordered list of fallbacks.

```ts
import { createFoundry, defineAgent, defineModelPolicy } from "@atypica/foundry";

const modelPolicy = defineModelPolicy({
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "some/model" },
  },
  defaultTier: "balanced",
});

const agent = defineAgent({
  id: "assistant",
  description: "A helpful assistant",
  system: "You are a helpful assistant.",
  model: { tier: "balanced" },
  tools: ["read", "grep", "glob"],
});

const foundry = await createFoundry({ modelPolicy, agents: [agent] });
const result = await foundry.run("assistant", { prompt: "Say hello." });
console.log(result.output);
await foundry.close();
```

`foundry.run` resolves the agent's model through the policy, boots the host on
first use, runs the prompt, and returns a `RunResult` whose `output` is the
assembled assistant text. Always `close()` the foundry to shut the host down.

## A minimal workflow

A workflow runs several agents in order, threading named artifacts between them.
Each step declares a `produces` name; later steps read earlier artifacts through
`consumes` and build their prompt from them.

```ts
import { createFoundry, defineAgent, defineModelPolicy, defineWorkflow, runWorkflow } from "@atypica/foundry";

const modelPolicy = defineModelPolicy({
  tiers: {
    fast: { providerID: "openrouter", modelID: "some/model" },
    balanced: { providerID: "openrouter", modelID: "some/model" },
    powerful: { providerID: "openrouter", modelID: "some/model" },
  },
  defaultTier: "balanced",
});

const writer = defineAgent({ id: "writer", description: "Writes text", system: "Write the requested text." });
const reviewer = defineAgent({ id: "reviewer", description: "Reviews text", system: "Review the text and list issues." });

const workflow = defineWorkflow({
  id: "write-review",
  steps: [
    { id: "write", agent: "writer", produces: { name: "draft" }, prompt: ({ input }) => input.prompt },
    { id: "review", agent: "reviewer", consumes: ["draft"], produces: { name: "review" },
      prompt: ({ artifacts }) => `Review:\n\n${String(artifacts.draft)}` },
  ],
  output: "review",
});

const foundry = await createFoundry({ modelPolicy, agents: [writer, reviewer] });
const result = await runWorkflow(foundry, workflow, { prompt: "Write a haiku about the sea." });
console.log(result.output);
await foundry.close();
```

`runWorkflow` resolves the final `WorkflowResult`; `result.output` is the
artifact named by the workflow's `output`. To observe progress live, iterate
`streamWorkflow` instead — see [Workflows](workflows.md).

## Next steps

- [Agents](agents.md) — descriptors, markdown authoring, tiers, tools, and permissions.
- [Workflows](workflows.md) — steps, artifacts, and streaming results.
- [Control flow](control-flow.md) — conditions, loops, and parallel groups.
- [Runtime](runtime.md) — embedded vs client modes, providers, events, and errors.
- [Local models with Ollama](local-models.md) — run Foundry entirely on your machine.
- [Agent library](agent-library.md) — the runnable Architect/Engineer/Reviewer factory.
- [API reference](../api/README.md) — the generated reference for every export.
