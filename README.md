# @atypica/foundry

Fundamental primitives for defining and running LLM agents on top of the
[OpenCode SDK](https://opencode.ai/docs/sdk/).

The shared core of the foundry software factory: provider-agnostic **agents**, a
**model policy** that maps capability tiers to concrete provider/models, a
declarative **workflow** layer (conditions, loops, parallel groups and `forEach`
iteration), and a thin runtime that boots an embedded OpenCode host and streams
results. It is the common foundation reused by every agent we build — and it
ships a reference Product/Planner/Architect/Engineer/Reviewer/Security agent
library plus a read-only Verifier as a working example.

> **Status: pre-1.0.** The core APIs are usable, but may change before 1.0.
> See the
> [changelog](https://github.com/atypica-uk/codename-foundry/blob/main/CHANGELOG.md)
> and
> [roadmap](https://github.com/atypica-uk/codename-foundry/blob/main/docs/roadmap.md).

## Install

```sh
npm install @atypica/foundry @opencode/sdk
```

Requires Node ≥ 26.4 and a provider supported by OpenCode. The package is ESM-only.
Client mode also needs `@opencode/client`. Isolated mode needs a Linux host with
Docker 20.10+ (the tested path); `containerCommand` can point at Podman.
Docker Desktop and Podman VMs on macOS cannot bridge the container-created Unix
sockets (see the [runtime guide](docs/guide/runtime.md#isolated-executor)).

## Define and run an agent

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

## Documentation

- [Getting started](https://github.com/atypica-uk/codename-foundry/blob/main/docs/guide/getting-started.md)
- [Local models with Ollama](https://github.com/atypica-uk/codename-foundry/blob/main/docs/guide/local-models.md)
- [Agents](https://github.com/atypica-uk/codename-foundry/blob/main/docs/guide/agents.md)
- [Workflows](https://github.com/atypica-uk/codename-foundry/blob/main/docs/guide/workflows.md)
- [Control flow](https://github.com/atypica-uk/codename-foundry/blob/main/docs/guide/control-flow.md)
- [Runtime](https://github.com/atypica-uk/codename-foundry/blob/main/docs/guide/runtime.md)
- [Agent library](https://github.com/atypica-uk/codename-foundry/blob/main/docs/guide/agent-library.md)
- [API reference](https://github.com/atypica-uk/codename-foundry/blob/main/docs/api/README.md)

## Security

Embedded and client modes run agents with tool access on the host they use —
your machine in embedded mode, the remote server's in client mode — and neither
is a sandbox. For an untrusted repository, `runtime: { mode: "isolated" }` runs
the agent in a credential-free container with no network, a proxy sidecar holding
provider keys, repository configuration and instructions suppressed, and
tool/path guards; see
[Runtime](https://github.com/atypica-uk/codename-foundry/blob/main/docs/guide/runtime.md#isolated-executor).
It is still not a complete sandbox: the workspace is writable (including any
secrets in it), shell is arbitrary inside the container, the local server API and
proxy token are reachable, and budgets are operational guardrails rather than a
security boundary. Per-turn capabilities are shipped. Read
[SECURITY.md](https://github.com/atypica-uk/codename-foundry/blob/main/SECURITY.md)
and the
[threat model](https://github.com/atypica-uk/codename-foundry/blob/main/docs/security/threat-model.md)
before pointing it at a repository you do not control.

## Development

```sh
mise install          # node + pnpm
mise run install      # dependencies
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

Without a key (or without `FOUNDRY_INTEGRATION=1`) the tests skip cleanly. They
are opt-in and are **not** part of the default CI; a deployment that wants them
should provide `OPENROUTER_API_KEY` through its own secret store. Keys are never
logged or committed.

## Contributing

See
[CONTRIBUTING.md](https://github.com/atypica-uk/codename-foundry/blob/main/CONTRIBUTING.md)
for local setup, the checks a change must pass, and the PR flow. Security reports
should follow
[SECURITY.md](https://github.com/atypica-uk/codename-foundry/blob/main/SECURITY.md).

## License

MIT — see
[LICENSE](https://github.com/atypica-uk/codename-foundry/blob/main/LICENSE).
