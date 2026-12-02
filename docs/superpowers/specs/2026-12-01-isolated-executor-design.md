# Isolated Executor — Design

**Date:** 2026-12-01
**Status:** Implemented as H7a (H7b adds per-turn capabilities; H4 follows both)
**Roadmap item:** H7a

---

## 1. Intent

Embedded mode runs agents with the caller's filesystem, environment and
credentials, and loads project-scoped OpenCode configuration from the target
repository. This design adds `runtime: { mode: "isolated" }`: a credential-free
agent container with no network, models reached through a proxy that holds the
API keys, repository configuration suppressed, and guards that reduce accidental
damage.

**The container is the security boundary.** The guards are defense-in-depth, not
a sandbox of their own: an agent with a shell can act anywhere inside the
container. What it cannot do is read host files outside the workspace, use
credentials, or reach the network except through the proxy.

## 2. Goals

- `runtime: { mode: "isolated" }` runs agents against a workspace directory with
  no provider credentials and no unrelated host secrets in the agent container.
- The agent container has no general egress: it can reach the proxy and nothing
  else.
- Repository OpenCode config, plugins, MCP servers and instruction files are not
  loaded.
- File tools are confined to the workspace; network, subagent, form and
  permission-asking tools are denied; shell use is deny-listed and documented as
  not a boundary.
- Models are reached through a proxy that owns credentials and only forwards to
  configured provider endpoints.
- The `Foundry` API is unchanged apart from `runtime`. Custom tools,
  OAuth/external credentials and `patch` are not supported in this mode.
- A missing or unusable container runtime fails loudly before a run starts.

## 3. Non-Goals

- A sandbox without a container runtime; Windows containers; Podman parity in
  phase 1 (the command is pluggable, Docker is the tested path).
- Provider wire-protocol translation beyond HTTP forwarding and auth headers.
- A hard command allowlist or a separate command-runner service. Shell is
  arbitrary code inside the container by design (option 1).
- Per-turn capabilities (H7b), budgets/usage (H10), and safe defaults (H4).
- Hiding the workspace from the agent; it is mounted read-write.
- Protecting against a compromised Docker/Podman daemon or a malicious image
  override chosen by the caller.

## 4. Architecture

```
host process
├─ Foundry runtime
│  ├─ container lifecycle (orphan reaper helper exists but is not invoked at startup)
│  ├─ IPC dir (0700, outside the workspace): server.sock, proxy.sock
│  └─ OpenCode client ──unix server.sock──► agent container
│
container runtime
├─ no network for the agent (--network none)
├─ sockets/ subdir bind-mounted at /run/foundry in both containers
├─ agent container: @opencode/server + relays + guard plugin
│  │    ├─ unix /run/foundry/server.sock ⇄ 127.0.0.1:4096 (host client)
│  │    ├─ 127.0.0.1:4097 ⇄ unix /run/foundry/proxy.sock (model proxy)
│  │    └─ /workspace (bind mount, read-write)
│  └─ proxy container (same image, FOUNDRY_ROLE=proxy)
│       ├─ listens on unix /run/foundry/proxy.sock
│       └─ attached to the per-instance network (egress only)
```

- **No TCP network on the agent.** The agent container runs with
  `--network none`; there is no bridge gateway, no DNS, and no published port.
  Host↔server and agent↔proxy traffic go through Unix sockets in a host IPC
  directory (mode 0700) bind-mounted into both containers.
- **Relays** in the agent entrypoint: a Unix listener that forwards to the
  loopback server port, and a loopback TCP listener that forwards to the proxy
  socket. They add no egress; the only reachable endpoint is the proxy socket.
- **Host↔server handshake.** `server.sock` is agent-writable, so the host never
  sends an HTTP request or the server password before identity is proven. The
  host connects, sends `FOUNDRY/1 <random challenge>`, and the agent relay must
  answer `FOUNDRY/1 HMAC-SHA256(serverPassword, challenge)` before any other
  bytes. An invalid or absent answer (for example a symlink to Docker's socket)
  closes the connection. The host also `lstat`s the path and requires a socket
  immediately before connecting. This blocks redirecting the host to another
  host socket; a malicious agent can still impersonate its own server, which it
  already controls.
- **Host client** uses a Unix-socket `fetch` that performs the handshake, then
  sends HTTP/1.1 with Basic auth over the same socket.
- **Agent container**: public `@opencode/server` `ServerProcess.start`, curated
  config, guard plugin at an absolute image path, `ripgrep` installed.
- **Proxy container**: listens on the proxy socket, holds keys, and is the only
  component with egress; it runs on a per-instance user-defined network (so
  container names resolve) that is not shared with the agent.
- **Guard plugin** and **lifetime** as below; the IPC dir replaces temp files
  and is deleted on close.

## 5. Configuration

```ts
type RuntimeOptions =
  | { mode: "embedded" }
  | { mode: "client"; baseURL: string; headers?: Record<string, string> }
  | {
      mode: "isolated";
      image?: string;                 // default: foundry/isolated:dev (built locally)
      containerCommand?: string;      // default: docker (Podman follow-up)
      workspace?: string;             // default: process.cwd()
      proxy?: {
        providerBaseURLs?: Record<string, string>;
        credentials?: Record<string, string>; // providerID -> API key
      };
    };
```

- `network` is intentionally absent: the agent always runs with `--network none`
  and the proxy on a per-instance user-defined network. Callers cannot opt out of
  egress isolation.
- `image` defaults to a locally built tag; if it is absent the executor fails
  with instructions to run `mise run isolated-image`, rather than pulling an
  unpublished image.
- `workspace` must be an absolute existing directory, not `/`, not `$HOME`, and
  not an ancestor of it; nullable escapes and symlinked roots are rejected.
- Credentials are API keys only, from `proxy.credentials` or the provider's host
  environment variable. Two per-instance secrets are generated separately: a
  **server password** for the host↔server Basic auth and a **proxy token** for
  agent↔proxy calls. Neither is exposed in the other's environment.
- **Provider registry** (used when `proxy.providerBaseURLs` has no override):

  | providerID | upstream base URL | env var | auth | model paths |
  |---|---|---|---|---|
  | `openai` | `https://api.openai.com/v1` | `OPENAI_API_KEY` | `Authorization: Bearer` | `/chat/completions`, `/responses`, `/models` |
  | `anthropic` | `https://api.anthropic.com/v1` | `ANTHROPIC_API_KEY` | `x-api-key` + `anthropic-version` | `/messages`, `/models` |
  | `openrouter` | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | `Authorization: Bearer` | `/chat/completions`, `/models` |
  | `google` | `https://generativelanguage.googleapis.com/v1beta` | `GOOGLE_GENERATIVE_AI_API_KEY` | query `key` | `/models/*:generateContent`, `/models/*:streamGenerateContent`, `/models/*:countTokens`, `/models` |
  | `mistral` | `https://api.mistral.ai/v1` | `MISTRAL_API_KEY` | `Authorization: Bearer` | `/chat/completions`, `/models` |

  A provider outside the registry needs `proxy.providerBaseURLs` plus a key in
  `proxy.credentials`. Ollama requires an explicit reachable URL.
- The generated provider config uses `settings.apiKey = <proxy token>` and
  `settings.baseURL` pointing at the proxy; the real provider key never enters
  the agent config, and the server password is not present in it either.
- Foundry does not read
  OpenCode's credential database; OAuth/external credentials fail validation
  with `INVALID_DESCRIPTOR`.
- Runs: `input.directory` must resolve (realpath) inside the workspace; it is
  mapped to `/workspace/<relative>`. Host `file://` attachments and sessions
  created outside this container are rejected with `INVALID_DESCRIPTOR`.

## 6. Components

### 6.1 Container configuration

Docker/podman arguments:

- `--name foundry-<id>-agent|proxy`, `--label foundry.instance=<id>`,
  `--label foundry.owner=<pid>`;
- agent: `--network none`, IPC `sockets/` subdir bind at `/run/foundry`, workspace
  bind mount at `/workspace`, read-only rootfs, tmpfs `/tmp` (256 MB), tmpfs
  `/home/foundry` and XDG dirs, `--user <host uid>:<host gid>`,
  `--cap-drop ALL`, `--security-opt no-new-privileges`, no host environment;
- proxy: per-instance user-defined network (egress; container-name DNS),
  IPC `sockets/` subdir bind at `/run/foundry`, read-only rootfs with a writable
  tmpfs for its socket dir if needed; credentials via a mode-0600 env-file,
  never argv;
- config file and curated config dir mounted read-only outside the workspace.

No container publishes a TCP port. The IPC directory is created on the host at
mode 0700, verified **outside the workspace**, and deleted on close; if no
suitable location exists, startup fails closed. Deterministic names and labels
let a reaper helper remove containers/networks from crashed runs of the same
user; it only removes resources whose `foundry.owner` PID is no longer alive
(24 h fallback). The runtime does not invoke it automatically.

### 6.2 Server and generated config

- `ServerProcess.start` per the spike; DB path under the tmpfs HOME; shutdown by
  interrupting the fiber, never `server.shutdown`.
- Generated config sets `providers.<id>.settings.baseURL` to
  `http://127.0.0.1:4097/<providerID>`, a placeholder key in the provider's expected
  credential field, `providers.<id>.models` with the configured model entries,
  `agents` (`system`, `description`, `mode`, `model`, `permissions`), `mcp: {}`,
  `plugins: ["/opt/foundry/plugins/guard"]`, no project plugins and no extra
  tools.
- The generated provider config points `settings.baseURL` at
  `http://127.0.0.1:4097/<providerID>` (the in-container relay) and
  `settings.apiKey` at the proxy token.
- Models are not fetched from models.dev (`models.fetch:false`); every configured
  model must appear in `model.list` before a run.
- Auth: the host sends HTTP Basic `opencode:<server password>`; the agent
  container's config uses the **proxy token** as `settings.apiKey` (not the
  server password). The proxy validates the proxy token; the host never sends it
  to the server.
- Readiness is fail-closed: poll until the guard plugin is `active`, every
  configured agent is listed, and `model.list` contains every configured model
  (10 s timeout → `RUNTIME_BOOT_FAILED`).

### 6.3 Guards (defense-in-depth)

The guard plugin implements hooks and a generated manifest:

| Tool | Treatment |
| --- | --- |
| `read`, `write`, `edit` | path must resolve (realpath) under the session directory, which must be under `/workspace` |
| `glob`, `grep` | `path` required and confined; pattern inputs are data, not paths |
| `patch` | denied in phase 1 (patch bodies cannot be path-checked reliably) |
| `shell` | deny-listed patterns, workdir under `/workspace`, scrubbed env, forced Git config; **not a boundary** |
| `cd` | denied |
| `task`/subagent, `question`/forms | denied |
| `webfetch`, `websearch`, `browser`, MCP, machine/PTY | denied |
| unknown tools | denied |

- `tool.execute.before` is authoritative for tool calls (including codemode).
  It enforces the per-agent tool allowlist from a manifest mounted read-only
  into the agent container, and rewrites or rejects file and shell inputs.
  `permission.evaluate` maps generated rules to allow/deny and never returns
  `ask` (any ask becomes deny); `shell.create.before` enforces workdir/env and
  injects:
  `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_SYSTEM=/dev/null`,
  `GIT_CONFIG_COUNT` with `safe.directory`, `core.hooksPath=/dev/null`,
  `core.fsmonitor=false`, `credential.helper=`. Do not set `include.path` (an
  empty value makes Git fail); repository includes are visible and documented.
  A test runs an actual `git status` in the container, not just the env object.
- Shell deny-list (best effort): obvious destructive and exfiltration patterns
  are rejected, including recursive deletes of `/workspace`, its top-level
  contents/globs, the session root, and `.`/`*` when they resolve to those;
  everything else inside the container is allowed. The threat model says so
  plainly.
- The agent process can reach the server API on loopback and can hold the
  password; the guard does not defend against that. The container is the
  boundary.

### 6.4 Proxy

- Routes `/<providerID>/...`, restricted per the registry's model paths, no
  `..`/encoded traversal, hop-by-hop headers stripped.
- Per-provider auth: bearer for OpenAI/OpenRouter/Mistral, `x-api-key` plus
  `anthropic-version` for Anthropic, query `key=` for Google; the run token is
  stripped before forwarding.
- Rejects unknown providers/paths and non-token callers; streams responses
  unchanged so Foundry's classifier and retries work.
- Listens on the IPC Unix socket `proxy.sock`, not TCP; the proxy container is
  the only component with egress.
- Keys only in the proxy env-file; the agent reaches the proxy solely through
  the relay to that socket.

### 6.5 Lifecycle

1. Validate config, directory and credentials; resolve image/command before
   starting anything.
2. Create the IPC dir on the host (0700, verified outside the workspace) with
   the secret/config files; single-flight start promise: start the proxy on the
   per-instance network, start the agent with `--network none`, then poll
   readiness over the Unix socket.
3. Cache the client host for the instance; map each run's directory to
   `/workspace/...`.
4. On `close()`: interrupt/stop both containers, remove them, delete the IPC
   dir and the network if any; idempotent. A reaper helper can remove labelled
   containers/networks only when the `foundry.owner` PID is no longer alive
   (24 h fallback), but startup does not invoke it automatically.

Failures map to `RUNTIME_BOOT_FAILED` (runtime/image/network/readiness),
`INVALID_DESCRIPTOR` (custom tools, `patch`-only policies, bad workspace,
OAuth), or `MODEL_UNAVAILABLE` (missing route/key/model).

## 7. Security Properties and Residual Risks

Protected: host credentials and files outside the workspace; repository
OpenCode config/plugins/MCP/instructions; egress except the proxy; arbitrary
host tool execution.

Residual, documented: the workspace (including `.env`, `.git/config`, hooks) is
visible and writable to the agent; shell is arbitrary code inside the container;
the agent can call the local server API and read its own token (proxy and server
tokens are separate, so this does not yield provider credentials); a malicious
agent can impersonate its own server over the handshake but cannot redirect the
host to another socket; the IPC dir and sockets are accessible to the same host
user and are deleted on close (a SIGKILL can leave them; mode 0700 limits
exposure); the proxy's key can be used for any allowed model path under the
configured provider base URL while the run lives; Docker/Podman daemon access is
privileged; orphaned containers, networks and IPC directories are possible after
SIGKILL and are not reaped automatically; no budgets/usage yet (H10); no
per-turn capabilities yet (H7b). Caller-supplied
`sessionID` is rejected in isolated mode, so foreign-session ambiguity cannot
arise.

## 8. Testing

- Unit: config/workspace/symlink validation; container args and env-file (no
  keys in argv); generated provider/agent config; readiness fail-closed; guard
  policy per tool, path traversal, patch denial, shell deny-list, env scrub, Git
  config; proxy auth/routing/traversal/headers; teardown and reaper.
- Fake executor: lifecycle order, single-flight, idempotent close, failures.
- Gated (`FOUNDRY_ISOLATED_INTEGRATION=1`, pre-built image, generous timeout,
  stub provider container): server+client with Basic auth; repo plugin/AGENTS
  not loaded; guard active; denied tool/path; workspace write persists; agent
  has no provider key and no public egress while the proxy route works;
  teardown removes labelled resources.
- `isolated/` has its own `tsconfig.json` and `mise run typecheck-isolated`.

## 9. Phasing

- **H7a:** this design. Container boundary, proxy, config suppression,
  confinement/denial guards, agent-level capabilities, docs.
- **H7b:** per-turn `CapabilitySet` on runs/steps and an authenticated control
  endpoint inside the agent container, plus per-root path policies.
- **H10:** budgets and usage records. H7a's threat-model update states this gap.
- **H4:** safe defaults depend on H7b's capability model and H10's visibility,
  not only H7a; the roadmap dependency is corrected accordingly.

## 10. Decisions

- Docker is the tested runtime; the command is pluggable but Podman parity is a
  follow-up.
- `foundry/isolated:dev` is built locally by `mise run isolated-image`; an
  override is trusted.
- Phase 1 denies `patch`; edit/write cover changes.
- Guards are defense-in-depth; the container is the boundary.
