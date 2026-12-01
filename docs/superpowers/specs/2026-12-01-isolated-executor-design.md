# Isolated Executor — Design

**Date:** 2026-12-01
**Status:** Proposed
**Roadmap item:** H7 (with H4 as its safe-default follow-up)

---

## 1. Intent

Embedded mode runs agents with the caller's filesystem, environment and
credentials, and loads project-scoped OpenCode configuration from the target
repository. The threat model documents that as the central gap. This design adds
a third executor mode, `isolated`, that runs the agent in a credential-free
container on its own network, reaches models through a proxy that holds the
credentials, and enforces tool and path policies inside the container.

## 2. Goals

- `runtime: { mode: "isolated" }` runs an agent against a target directory
  without giving the container any provider credentials or unrelated host
  secrets.
- The agent container has no general egress: it can reach the model proxy and
  nothing else.
- Repository-scoped OpenCode configuration, plugins and MCP servers are **not
  loaded** in isolated mode.
- Tool calls are guarded: allowed capabilities only, paths resolved inside the
  workspace, commands checked, Git forced into a safe configuration.
- Model traffic flows through a proxy that owns the credentials and only
  exposes the configured provider routes.
- The `Foundry` API, workflows, agents and model policy are unchanged apart from
  `runtime` and (phase 2) per-turn capabilities. Custom tools are not supported
  in isolated mode.
- A missing or unusable container runtime fails loudly before a run starts.

## 3. Non-Goals

- A sandbox on macOS/Windows without a container runtime, Kubernetes, or a
  cloud executor.
- Provider wire-protocol translation. The proxy forwards HTTP to the provider's
  real base URL; providers whose endpoint cannot be pointed at a proxy are
  listed as unsupported in isolated mode.
- Network egress control finer than "proxy only" (per-host allowlists inside
  the proxy are a later hardening).
- Per-turn capabilities in phase 1 (see §9); they land in phase 2.
- Windows containers; the reference image is Linux.
- Hiding the target repository from the agent. It is mounted read-write so the
  agent can do its job; that is the point.

## 4. Architecture

```
host process
├─ Foundry runtime (isolated executor)
│  ├─ container lifecycle (CLI)
│  ├─ OpenCode client ──HTTP──► agent container (published port, token)
│  └─ model proxy ◄──internal network── agent container
│       └─ HTTPS ──► provider (credentials live here)
│
docker/podman
├─ internal network (<internal>, no egress)
│  ├─ agent container: OpenCode SDK host + Foundry plugin + guards
│  │    └─ /workspace (bind mount, read-write)
│  └─ proxy container: same image, proxy role
│       └─ attached to the default network (egress) as well
└─ nothing else
```

- The **agent container** runs `@opencode/server` directly (not the unexported
  `createWithHost`): a config file supplies the Foundry bridge and guard plugins
  by module specifier, `config.project: false`, no project plugins/MCP, and
  provider routes pointing at the proxy. The server listens on an ephemeral port
  with a password; Foundry connects through the existing client path with the
  matching auth header.
- **Custom tools (`ToolDescriptor.execute`) are rejected in isolated mode.**
  Their closures live in the host process and cannot cross into the container.
  Phase 1 accepts only built-in tools and tools packaged into the image; a config
  with custom tools fails with `INVALID_DESCRIPTOR` and a clear message.
- The **proxy container** is the same image in a `proxy` role: it listens on the
  internal network, validates the run token, and forwards requests to the
  provider base URL with the real credentials. It is attached to the default
  network for egress; the agent container is not.
- The **container is per `Foundry` instance**, not per run: the workspace mount,
  network, proxy and token are fixed at first use. Runs may use subdirectories of
  the workspace; `input.directory` must resolve inside it and is translated to
  the container path. `close()` tears everything down.

## 5. Configuration

```ts
type RuntimeOptions =
  | { mode: "embedded" }
  | { mode: "client"; baseURL: string; headers?: Record<string, string> }
  | {
      mode: "isolated";
      image?: string;                 // default: foundry/isolated:<version>
      containerCommand?: "docker" | "podman" | string;
      workspace?: string;             // default: process.cwd(); fixed per Foundry
      network?: string;               // default: generated per Foundry
      token?: string;                 // default: random per Foundry
      proxy?: {
        providerBaseURLs?: Record<string, string>; // extra/override routes
        credentials?: Record<string, string>;      // providerID -> API key
        allowHosts?: string[];        // future: per-host egress policy
      };
    };
```

Defaults: the reference image, `docker` then `podman` discovery, the workspace
mounted at `/workspace`, a generated internal network, a random 32-byte token,
and provider base URLs from a built-in registry (`openai`, `anthropic`,
`openrouter`, `google`, `mistral`).

**Credentials are API keys only, and only from `proxy.credentials` or the
provider's environment variable on the host** (for example
`OPENROUTER_API_KEY`). Foundry does not read OpenCode's credential database or
support OAuth/external credentials in isolated mode; those fail with a clear
`MODEL_UNAVAILABLE` message. Keys are passed to the proxy container only.

`workspace` is fixed for the lifetime of the `Foundry` instance. A run whose
`input.directory` resolves outside it fails before any session is created.

## 6. Components

### 6.1 Runner entrypoint (inside the agent container)

Confirmed by the spike (`ServerProcess.start` from `@opencode/server/process`):

- Start the public `ServerProcess.start` with `Effect.runFork(Effect.scoped(...))`,
  `hostname: "0.0.0.0"`, a per-instance `password`, and
  `database: { path: "/tmp/opencode/state.db" }` (the default is `:memory:`).
  Shut down by interrupting the fiber / closing the scope; do **not** await
  `server.shutdown` (it never resolves without a lifecycle callback).
- `config.project: false` suppresses project `opencode.json`, `.opencode`
  plugins and `AGENTS.md`. Global instructions still load from the config
  directory, so set `config.directory` to a Foundry-owned empty directory
  (mounted read-only) instead of the user's config.
- `models: { fetch: false }` avoids background models.dev egress; providers are
  supplied by generated config.
- Generated config uses OpenCode's `agents` shape (`description`, `system`,
  `mode`, `permissions`, `model`); there is no per-agent `tools` field, so the
  guard plugin owns the tool allowlist.
- Plugins are absolute paths inside the image (for example
  `/opt/foundry/plugins/guard`). Relative `config.content` plugin paths resolve
  against the session directory — the untrusted repository — and must not be
  used. Each plugin is a directory with a `package.json`/entry, not a single
  file.
- Readiness is asynchronous: poll `agent.list`/`plugin.list` until the
  configured agents and `guard` plugin appear (timeout ~10 s) before running.
- Auth is HTTP Basic with username `opencode` and the password; the host client
  sends `Authorization: Basic base64("opencode:" + password)`.

### 6.2 Proxy

- Routes are `/<providerID>/<path>`; the proxy strips the prefix, joins the
  provider's real base URL, replaces credentials, forwards method/body/headers,
  and streams the response (SSE intact).
- Rejects unknown provider IDs, non-token callers, and requests to anything but
  the configured upstream.
- Local providers (Ollama) are unsupported by default: the proxy cannot assume
  a host-reachable address. A caller may set `proxy.providerBaseURLs.ollama` to
  a reachable URL (for example a host gateway) and accept that route.
- Reports upstream errors verbatim so Foundry's classifier and retries keep
  working.
- Runs in the same image with `FOUNDRY_ROLE=proxy`; credentials arrive through
  the proxy container's environment only (Foundry-controlled, not agent).

### 6.3 Guards (inside the agent container)

Implemented by the Foundry guard plugin (a directory package mounted into the
image) with a generated agent manifest (tool allowlist per agent) and the
OpenCode plugin hooks:

- `tool.execute.before` is the authoritative chokepoint for model tool calls,
  including codemode. It enforces the per-agent tool allowlist from the
  manifest and rewrites or rejects file and shell inputs.
  `permission.evaluate` is also implemented for tools that call
  `permission.assert`, mapping generated `permissions` to allow/deny; it never
  returns `ask`.
- File tools resolve paths against `/workspace` (which is the session cwd);
  `cd` is denied in isolated mode, so relative paths cannot change roots.
- `shell.create.before` enforces the command policy, working directory under the
  workspace, and a scrubbed environment (`GIT_*`, `SSH_*`, proxy/credential
  variables removed); `shell` commands run with
  `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_SYSTEM=/dev/null`,
  `safe.directory=/workspace`.
- Subagent/task, question/form and permission-asking tools are denied in phase 1;
  host-internal operations (compaction, titles, formatter/LSP shells) are
  allowed but pass through the same cwd/env policy.
- The guard applies to the catalog's agents; unknown agent IDs are denied.

### 6.4 Capabilities

**Phase 1:** derive from the agent's `tools` allowlist and the isolated-mode
default policy (deny by default; the run descriptor must opt in). Existing
`permissions` rules are translated into the guard's allow/deny set; `ask` is
treated as deny. No new public API.

**Phase 2:** add a `CapabilitySet` (allowed tools, path roots, command policy,
network tools) to `RunInput` and workflow steps, sent to a runner control
endpoint before the session starts and enforced per session. This is the
issue #28 lesson 8 deliverable and gets its own spec revision.

### 6.5 Lifecycle

1. On first use, validate configuration (no custom tools, credentials present
   for every configured provider), resolve the image, discover the container
   command.
2. Create the internal network and start the proxy; attach the proxy to the
   default network for egress.
3. Start the agent container with the workspace mount, tmpfs `/tmp` and a
   writable HOME/XDG dirs, read-only root filesystem, no host env, token;
   publish the port on `127.0.0.1` only; poll the server until the configured
   agents and guard plugin are registered (timeout → `RUNTIME_BOOT_FAILED`).
4. Create the OpenCode client with the server auth header and cache the host as
   today. Runs map `input.directory` to a subdirectory of `/workspace`.
5. On `close()` (or a startup failure): stop and remove both containers and the
   network. Teardown always runs, including on partial startup failure.

## 7. Security Properties

- The agent container has no provider credentials and no general network path;
  it can reach only the proxy.
- The proxy holds credentials and exposes only configured provider routes.
- Repository config/plugins/MCP are not loaded (`config.project: false`, empty
  `mcp`, no project plugins), and repository instruction files are disabled.
- Tool use is deny-by-default with path and command checks; `ask` is never used,
  `cd` and subagents are denied, and the shell environment is scrubbed.
- Only the workspace is mounted. The container runs as a non-root UID with a
  read-only root filesystem, tmpfs `/tmp`, no added capabilities and
  `no-new-privileges`; the agent port binds `127.0.0.1` only.
- Teardown is guaranteed; containers and networks are named per `Foundry`
  instance.

Residual risks are documented: the repository is writable; the proxy key is
usable for its configured upstream while the run lives; Docker/Podman daemon
access is itself privileged.

## 8. Failure and Degradation

- No container command, daemon unreachable, image missing and not pullable, or
  no permission to create networks → `RUNTIME_BOOT_FAILED`, actionable message.
- Custom tools, OAuth/external credentials, or a run directory outside the
  workspace → `INVALID_DESCRIPTOR` before any container starts.
- Provider without a proxy route or without a host credential →
  `MODEL_UNAVAILABLE`, naming the provider, before the run.
- Proxy upstream errors flow through existing classification/retry.
- Container crash mid-run → `run.failed` (`RUN_FAILED`, environment); teardown
  still runs.
- Windows/macOS without a container runtime → same boot failure; no silent
  fallback to embedded.

## 9. Phasing

- **H7a (this item, first PRs):** executor mode, runner/proxy image contract,
  lifecycle, repo-config suppression, client wiring, agent-level capability
  guards, teardown, docs and threat-model update. Integration tests gated on a
  container runtime (`FOUNDRY_INTEGRATION=1` plus a Docker check). Budgets and
  usage records remain H10; the threat-model update must state that isolated
  mode does not yet meet §7's budget requirement.
- **H7b (follow-up):** per-turn `CapabilitySet` on runs and workflow steps,
  control endpoint, guard enforcement per session, docs/tests.
- **H4 (after H7):** isolated mode defaults to deny; embedded keeps the
  documented dev-mode allow-all.

## 10. Testing

- Unit: config validation, route table, provider registry, guard path
  resolution (traversal, symlinks), command policy, capability mapping, teardown
  on every failure path.
- Fake executor: lifecycle against a command stub that records arguments
  (image, mounts, network, env, no credentials) and prints ready.
- Proxy: token rejection, unknown provider, prefix stripping, streaming
  passthrough, credential injection (test upstream).
- Integration (gated): real Docker, a trivial agent against a stub provider
  proxy, assertion that `/workspace` changes persist and that a request to the
  internet from the agent fails while the proxy route works.
- Security: no provider key appears in container env/args; repo `.opencode`
  and `opencode.json` are not loaded (a malicious plugin marker never runs).

## 11. Decisions

- **Image distribution:** ship a reference Linux image from a repo Dockerfile,
  versioned with the package, and allow `image` overrides that satisfy the
  entrypoint contract. Custom tools are not supported in phase 1.
- **Proxy registry coverage:** OpenAI-compatible providers plus Anthropic and
  OpenRouter-style routes; unknown providers require an explicit
  `proxy.providerBaseURLs` entry. Local providers (Ollama) require a reachable
  URL set by the caller.
- **Credentials:** API keys from `proxy.credentials` or the host environment
  only; no OpenCode credential database, OAuth or external credentials.
- **Container lifetime:** per `Foundry` instance, workspace fixed at creation.
- **Platform support:** integration tests run only where a container runtime and
  Linux image are available; unit tests cover the rest.

## 12. Risks

- **Container lifecycle is a large surface** (networks, cleanup, signals). A
  fake executor and a single teardown path keep it testable.
- **Provider base URL overrides may not cover every provider.** Start narrow and
  fail loudly; add routes as needed.
- **Guard hooks depend on OpenCode plugin semantics** (`tool.execute.before`,
  `permission.evaluate`, `shell.create.before`). The spike verified plugin
  loading and `agent.list`, but not end-to-end permission enforcement (needs a
  working provider); the gated integration suite must exercise a denied tool and
  a blocked path/command.
- **Image size/deps:** the spike's server-only install is ~390 MB and needs
  glibc (PTY prebuilds have no musl build). Use `node:24-bookworm-slim`, set
  `models.fetch: false`, and allow the `@parcel/watcher` build under pnpm.
- **Readiness is asynchronous** (agents/plugins register ~0.2–0.8 s after a
  session; cold start slower). Poll with a timeout; never assume immediate.
- **Shutdown semantics:** scope close/fiber interrupt, not `server.shutdown`.
- **Per-turn capabilities are deferred**, so phase 1 still fixes capabilities
  per agent/run. That is a documented, temporary gap.
