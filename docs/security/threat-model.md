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
| Target repository content | **Untrusted** | May contain prompt injection aimed at the agent. |
| Agent markdown and custom tools | Trusted only if you trust their source | They run with the agent's capabilities; a malicious one is code execution. |
| OpenCode host (embedded) | Runs with the caller's privileges | Same process, filesystem, environment and credentials. |
| OpenCode server (client mode) | A remote service you trust | Owns agents, tools and permissions; Foundry adds no protection. |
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
- The target repository is untrusted input. A prompt injection that convinces
  the agent to run a tool is not prevented by Foundry.

### Client

Foundry connects to an external OpenCode server via `@opencode/client`. The
bridge plugin is **not** installed locally: the remote server owns agents,
tools and permissions. Foundry sends prompts, attachments and session
operations, and receives events.

Foundry therefore adds no security boundary in this mode. Whether the remote
server is isolated, credential-free or network-restricted is entirely the
server operator's responsibility.

### Isolated (planned, not implemented)

Roadmap item H7. Until it exists, do not assume any container, credential or
network separation when reading Foundry documentation.

## 4. Threats

### T1. Prompt injection from the target repository

Code, comments, fixtures and generated files can instruct the agent to take
unrelated actions: read credentials, exfiltrate files, run destructive
commands, or weaken its own configuration.

**Today:** not prevented. Mitigate with least-privilege `tools`, explicit
`deny`/`ask` rules, a disposable checkout, and no unrelated secrets in the
environment.

### T2. Tool side effects

`shell`, `write`, `edit` and `patch` can modify anything the process can reach.
There is no path allowlist, no command allowlist and no safe forced Git
configuration.

**Today:** not prevented. Point the runtime at a directory you can discard, and
review what the agent changed.

### T3. Credential exposure

Provider keys and OpenCode authentication live in the process environment or
the OpenCode configuration. Any tool that can read the environment or files can
read them.

**Today:** not prevented and not brokered. Use short-lived, narrowly scoped
keys; keep unrelated secrets out of the agent's environment.

### T4. Data egress to model providers

Prompts, attached files, tool output and workflow artifacts (plans, code,
reviews) are sent to whichever provider the model policy selects. Provider
retention, logging and jurisdiction apply. Foundry does not store this data
itself.

**Today:** unavoidable when using a hosted provider. Choose providers and
policies accordingly; local models are an option.

### T5. Artifact propagation across steps

Workflow artifacts become the next step's prompt. A plan or review can carry
sensitive repository content into a later model call, possibly on a different
provider tier.

**Today:** not redacted. Keep sensitive material out of the working directory,
or keep every tier on a provider you trust equally.

### T6. Supply chain

Markdown agents, custom tools, OpenCode plugins and the dependency tree run
with the agent's privileges. A malicious or compromised one is arbitrary code
execution.

**Today:** not verified or signed. Load agents and tools only from sources you
trust.

### T7. Event and log leakage

`FoundryEvent` streams include text deltas, tool input and tool results. Logs,
rendered output and transcripts can therefore contain code and secrets.

**Today:** consumers are responsible for storing and sharing these streams.

### T8. Cost and denial of service

Loops are bounded by `maxIterations`, and retries by `attempts`, but there are
no token, cost or wall-clock budgets per run (roadmap H10). A hostile or
confused run can still consume significant model spend.

## 5. What Foundry does not protect against

- Running untrusted repositories or untrusted agent definitions.
- Filesystem, process, network or credential isolation.
- Exfiltration through model providers or tool calls.
- Malicious plugins, tools or dependencies.
- Resource exhaustion and spend.
- Incorrect, unsafe or vulnerable code written by agents.

Permission rules are OpenCode policy, not a security boundary. `ask` requires a
human to answer; in a headless run it blocks, which is why the default is
allow-all.

## 6. Guidance for the current modes

1. Work in a dedicated checkout or disposable environment, never a repository
   with unrelated secrets.
2. Give the process only the credentials the run needs, scoped as narrowly as
   possible.
3. Use the smallest `tools` allowlist that can do the job, and explicit
   `permissions` where you can.
4. Prefer local models when the content cannot leave the machine.
5. Review the agent's changes and tool activity before trusting the result.
6. Treat event streams and logs as sensitive.
7. For `client` mode, trust the remote server's isolation only if you operate
   it; Foundry adds nothing.

## 7. Requirements for isolated mode (H7)

The isolated executor must provide, at minimum:

- a container with **no credentials** in the agent's environment;
- its own network policy, with provider access through a small proxy that
  holds the credential and exposes only the fixed operations needed;
- a minimal environment and filesystem, with no extra Linux privileges;
- tool-call guards for allowed paths, allowed commands and safe forced Git
  configuration;
- treatment of the target repository's own configuration as untrusted;
- per-turn capabilities rather than fixed per-agent permissions;
- budgets and a usage record per run;
- documented boundaries: what the mode does and does not protect against.

Until that exists, the guidance in section 6 is the whole of Foundry's
security story.

## 8. Reporting

See [SECURITY.md](../SECURITY.md). Use GitHub private security advisories; do
not open a public issue for a suspected vulnerability.
