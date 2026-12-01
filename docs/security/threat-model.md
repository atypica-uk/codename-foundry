# Foundry Threat Model

**Status:** current as of 2026-12-01. Covers the executor modes that exist:
`embedded` (default) and `client`. The isolated executor is planned, not
implemented; its requirements are listed at the end so that mode does not
repeat the gaps described here.

## 1. What Foundry is

Foundry is a framework for defining and running agents on top of OpenCode. It
composes prompts, agent descriptors, model policy and workflows, and hands work
to an OpenCode host. It does **not** provide a sandbox, a filesystem jail, a
network boundary, a credential broker or a model proxy.

Security therefore depends on the mode, the host, the repository being worked
on and how the caller configures agents and tools.

## 2. Trust boundaries

| Component | Trusted? | Notes |
| --- | --- | --- |
| Caller's code and configuration | Trusted | Chooses the directory, agents, tools, model policy and permissions. |
| Target repository content | **Untrusted** | May contain prompt injection **and OpenCode project configuration, plugins and MCP servers**. |
| Agent markdown | Trusted only if you trust its source | Parsed into descriptors and prompts; it is instructions, not executable code. |
| Custom tools and OpenCode plugins | Trusted only if you trust their source | Executed in-process; a malicious one is code execution. |
| OpenCode host (embedded) | Runs with the caller's privileges | Same process, filesystem, environment and credentials. |
| OpenCode server (client mode) | A remote service you trust | Owns agents, tools, permissions and configuration; Foundry adds no protection. |
| Model providers | External | Receive prompts, attachments and workflow artifacts. |
| Events, logs and rendered output | Sensitive | May contain code, file contents, tool input and secrets. |

## 3. Executor modes

### Embedded (default)

The host runs in-process via `@opencode/sdk`. The bridge plugin registers the
configured agents and tools. An agent's `tools` allowlist scopes which tools
exist; `permissions` decides whether an action is allowed, denied or asked.

- Agents that omit `permissions` (or pass an empty list) get a single allow-all
  rule so headless runs do not block on an unanswerable prompt.
- There is no filesystem jail, command sanitizer, network policy or credential
  broker. A `shell` tool is a shell in the caller's environment.
- **The run directory and its ancestors are passed to OpenCode, which loads
  project-scoped configuration from them**: `opencode.json(c)`,
  `.opencode/opencode.json(c)`, local plugins under `.opencode/plugin(s)`, and
  MCP server definitions. Foundry's
  `tools` and `permissions` do not constrain that loading; repository-controlled
  plugins and MCP commands run with the caller's privileges.
- A prompt injection that convinces the agent to run a tool is not prevented by
  Foundry.

### Client

Foundry connects to an external OpenCode server via `@opencode/client`. The
bridge plugin is **not** installed locally: the remote server owns agents,
tools, permissions and configuration. Foundry sends prompts, attachments and
session operations, and receives events.

- The local descriptor's `tools` and `permissions` are **inert** in this mode.
  The remote agent's configuration is what runs.
- The local model policy is still used: Foundry calls `switchModel` on the
  remote session with the tier's model.
- Whether the remote server is isolated, credential-free or network-restricted
  is entirely the server operator's responsibility. Foundry adds no boundary.

### Isolated (planned, not implemented)

Roadmap item H7. Until it exists, do not assume any container, credential or
network separation when reading Foundry documentation.

## 4. Threats

### T1. Prompt injection from the target repository

Code, comments, fixtures and generated files can instruct the agent to take
unrelated actions: read credentials, exfiltrate files, run destructive
commands, or weaken its own configuration.

**Today:** not prevented. Mitigate with least-privilege `tools`, complete
`permissions` rules, a disposable checkout, and no unrelated secrets in the
environment.

### T2. Tool side effects

`shell`, `write`, `edit` and `patch` can modify anything the process can reach.
There is no enforced path allowlist, command allowlist or safe forced Git
configuration.

**Today:** not prevented. Point the runtime at a directory you can discard, and
review what the agent changed.

### T3. Repository-controlled configuration, plugins and MCP servers

OpenCode loads project configuration from the run directory **and its
ancestors**, including local plugins and MCP server definitions. Those execute
with the caller's privileges and are **not** limited by Foundry's `tools` or
`permissions`. A hostile repository can therefore execute code when the
session's location is initialized or first used, without any model or prompt
injection involved.

**Today:** not prevented. A disposable checkout does not help: the malicious
configuration is inside it. Inspect or remove `opencode.json(c)` and
`.opencode/` in the run directory **and every ancestor up to the checkout
root** before running against an untrusted repository, or wait for the isolated
executor, which treats repository configuration as untrusted.

### T4. Permission prompts are not answerable

OpenCode defaults any action/resource not matched by an explicit rule to `ask`.
Foundry exposes no permission-reply API and does not surface permission requests
as events, so an `ask` cannot be answered **through Foundry** in either mode. A
partial `permissions` list therefore makes every unmatched action hang the run
instead of denying it. Only an omitted/empty list (allow-all) or a complete rule set is
safe for headless use.

**Today:** fail-closed in the sense that the run blocks, but not usefully. Use
complete rules or none.

### T5. Credential exposure

Provider keys and OpenCode authentication live in the process environment or
the OpenCode configuration. Any tool that can read the environment or files can
read them.

**Today:** not prevented and not brokered. Use short-lived, narrowly scoped
keys; keep unrelated secrets out of the agent's environment.

### T6. Data egress to model providers

Prompts, attached files, tool output and workflow artifacts (plans, code,
reviews) are sent to whichever provider the model policy selects — or the
provider named by an agent's explicit `{ providerID, modelID }` override, which
bypasses the policy. Provider retention, logging and jurisdiction apply.
Foundry does not store this data itself.

A tier can list several models. On `model_unavailable`, the runtime
automatically falls back to the next candidate before any output, so a
local-first tier with a hosted fallback can send content off the machine
without the caller intending it. Aggregator providers (for example OpenRouter)
may route further upstream beyond the named provider.

**Today:** unavoidable when using a hosted provider. Keep every candidate of a
tier local, and check explicit agent model overrides, if the content must not
leave the machine; choose providers and policies accordingly.

### T7. Direct network egress through tools

`webfetch`, `websearch` and MCP tools can send data over HTTP or to another
service directly. This is independent of the model provider: a prompt injection
can exfiltrate secrets even when the model is local.

**Today:** not prevented. Treat network tools as exfiltration channels and
leave them out of the allowlist unless the task needs them.

### T8. Artifact propagation across steps

Workflow steps receive the artifacts they declare in `consumes`, and those
values become part of the next prompt. A plan or review can carry sensitive
repository content into a later model call, possibly on a different provider
tier.

**Today:** not redacted. Keep sensitive material out of the working directory,
or keep every tier on a provider you trust equally.

### T9. Supply chain

Custom tools, OpenCode plugins and the dependency tree execute in-process with
the agent's privileges. A malicious or compromised one is arbitrary code
execution. Markdown agents are not executed, but their instructions are still
untrusted input and can direct the agent to misuse its tools.

**Today:** not verified or signed. Load agents and tools only from sources you
trust.

### T10. Event and log leakage

`FoundryEvent` streams include text deltas, tool input and tool results. Logs,
rendered output and transcripts can therefore contain code and secrets.

**Today:** consumers are responsible for storing and sharing these streams.

### T11. Cost and denial of service

Loops are bounded by `maxIterations`, and retries by `attempts`, but there are
no token, cost or wall-clock budgets per run (roadmap H10). A hostile or
confused run can still consume significant model spend.

## 5. What Foundry does not protect against

- Running untrusted repositories, including their OpenCode config, plugins or
  MCP servers.
- Running untrusted agent definitions, custom tools or plugins.
- Filesystem, process, network or credential isolation.
- Exfiltration through model providers, network tools or tool calls.
- Resource exhaustion and spend.
- Incorrect, unsafe or vulnerable code written by agents.

Permission rules are OpenCode policy, not a security boundary. They are not a
sandbox, do not default to deny, and cannot be answered by Foundry.

## 6. Guidance for the current modes

1. Work in a dedicated checkout or disposable environment, never a repository
   with unrelated secrets.
2. Inspect or remove `opencode.json(c)` and `.opencode/` in the run directory
   and every ancestor up to the checkout root before running in an untrusted
   repository; dedicated checkouts do not remove that risk.
3. Give the process only the credentials the run needs, scoped as narrowly as
   possible.
4. Use the smallest `tools` allowlist that can do the job; omit network tools
   unless needed.
5. Use either no `permissions` (the documented allow-all default) or a complete
   rule set; partial rules make unmatched actions `ask` and hang.
6. Keep every model in a tier local, and check explicit agent overrides, if
   content must not leave the machine; a hosted fallback can receive it
   automatically.
7. Review the agent's changes and tool activity before trusting the result.
8. Treat event streams and logs as sensitive.
9. In `client` mode, configure tools/permissions on the remote server: local
   descriptors' settings are ignored.

## 7. Requirements for isolated mode (H7)

The isolated executor must provide, at minimum:

- a container with **no credentials** in the agent's environment;
- its own network policy, with provider access through a small proxy that
  holds the credential and exposes only the fixed operations needed;
- a minimal environment and filesystem, with no extra Linux privileges;
- tool-call guards for allowed paths, allowed commands and safe forced Git
  configuration;
- treatment of the target repository's own configuration, plugins and MCP
  definitions as untrusted and not loaded inside the agent;
- per-turn capabilities rather than fixed per-agent permissions;
- budgets and a usage record per run;
- documented boundaries: what the mode does and does not protect against.

Until that exists, the guidance in section 6 is the whole of Foundry's
security story for the implemented modes.

## 8. Reporting

See [SECURITY.md](../../SECURITY.md). Use GitHub private security advisories;
do not open a public issue for a suspected vulnerability. If the advisory form
is unavailable, a public issue asking maintainers to enable private reporting,
with no vulnerability details, is the only permitted public step.
