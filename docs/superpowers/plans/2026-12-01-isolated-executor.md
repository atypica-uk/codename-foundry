# Isolated Executor (H7a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `runtime: { mode: "isolated" }`: a credential-free agent container with no network, a proxy sidecar holding API keys, repo config/instructions suppressed, guard plugins for confinement and denial, and the existing client path.

**Architecture:** Config validation and workspace mapping; a container-CLI adapter (Unix-socket IPC dir, proxy + agent containers, readiness, teardown, reaper); a generated OpenCode config and guard plugin inside the image; the host connects with Basic auth over the Unix socket. One container set per `Foundry` instance. The container is the boundary; guards are defense-in-depth.

**Tech Stack:** TypeScript, Node 24, `@opencode/server`/`@opencode/sdk` 2.4.2, `effect` 4.1, Vitest, mise, Docker CLI.

**Spec:** `docs/superpowers/specs/2026-12-01-isolated-executor-design.md`

**Delivery:** 1–2 (config + lifecycle), 3 (guard plugin), 4 (image/proxy), 5 (wiring), 6 (gated integration), 7 (docs) as six small PRs.

## Global Constraints

- No comments in `src/` except JSDoc; no new npm runtime deps; container CLI is external; `isolated/` is its own package with its own tsconfig.
- Isolated mode rejects custom tools, `patch`-only policies, OAuth/external credentials, host attachments/sessions, and run directories outside the fixed workspace.
- API keys only, from `proxy.credentials` or provider env on the host; keys reach only the proxy, via a 0600 env-file, never argv or the agent env.
- No caller-supplied network. The agent runs with `--network none`; the proxy runs on a per-instance user-defined network for egress; all host↔server and agent↔proxy traffic uses Unix sockets in a 0700 IPC dir verified outside the workspace.
- Agent container: read-only rootfs, tmpfs `/tmp` (256 MB), tmpfs HOME/XDG, `--user <host uid>:<gid>`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `/workspace` bind mount, IPC `sockets/` bind, no host env, no published ports.
- The IPC dir holds the server/proxy sockets and secret files; it must be outside the workspace and is deleted on close.
- Generated config: `config.project:false`, curated empty `config.directory`, `config.claude:false`, `mcp:{}`, `models.fetch:false`, absolute `/opt/foundry/plugins/guard`, no per-agent tools, no top-level tools.
- Readiness is fail-closed: guard `active`, all agents listed, all configured models in `model.list` (10 s → `RUNTIME_BOOT_FAILED`).
- Guards never return `ask`; deny `patch`, `cd`, subagents, questions/forms, network/MCP/browser/PTY/machine tools; shell is deny-listed and documented as not a boundary.
- Every task ends with `mise run test && mise run typecheck` green; image tasks also run `mise run typecheck-isolated`.

## Review Focus

- Credentials never appear in agent args/env; only the proxy gets them, via env-file.
- An outside workspace/directory fails before any container starts.
- Teardown and the reaper cover partial startup, crash and SIGKILL remnants; `close()` is idempotent.
- Repo config/plugins/MCP/AGENTS and `$HOME/.claude/CLAUDE.md` are not loaded.
- A failed guard plugin or missing model fails readiness, not a silent unguarded run.
- File tools cannot escape `/workspace`; `patch` is denied; shell bypass is documented, not claimed as blocked.
- Host-vs-container port, uid/mount ownership, tmpfs writability and image build are concrete.
- Embedded/client behaviour is untouched.

## Implementation Notes

- **Server-start handoffs (Task 4/5):** `config.project:false`, `config.claude:false`, a curated empty `config.directory` (`/opt/foundry/config/curated`), and `models.fetch:false` are `ServerProcess.start` options, not generated-config content. They must be passed explicitly by the server entrypoint and by the isolated host wiring; Task 4's tests must assert all four.
- **Permissions semantics:** an agent with no `permissions` currently receives `[{ action: "*", resource: "*", effect: "allow" }]` in the isolated manifest. This is existing behavior and is documented rather than changed in this fix round.
- **IPC layout:** the per-instance IPC root is mode 0700 and outside the workspace. Only its `sockets/` subdirectory is bind-mounted at `/run/foundry` in both containers, so the proxy env-file and provider keys in the IPC root are never reachable from the agent.

---

### Task 1: Config, validation, workspace mapping, manifest type, executor seam

**Files:**
- Modify: `src/config/config.ts`, `src/runtime/foundry.ts` (validation only)
- Create: `src/runtime/isolated/config.ts`, `src/runtime/isolated/workspace.ts`, `src/runtime/isolated/manifest.ts`, `src/runtime/isolated/configFile.ts`, `src/runtime/isolated/executor.ts`
- Test: `test/runtime/isolated/config.test.ts`, `workspace.test.ts`, `manifest.test.ts`, `configFile.test.ts`

**Interfaces:**
- `IsolatedRuntimeOptions` (spec §5) added to `RuntimeOptions`.
- Provider registry (spec §5 table) exported as `PROVIDER_REGISTRY`.
- `ResolvedIsolatedConfig { image; command; workspace; serverPassword; proxyToken; routes; credentials; containerName; proxyName; networkName }` (both secrets random per instance).
- `resolveIsolatedConfig(options, policy, agents): ResolvedIsolatedConfig` — rejects custom tools, `patch`-only tool sets, missing keys/routes, OAuth hints, bad workspace (`/`, `$HOME`, non-dir, symlink), unknown providers without an explicit route.
- `mapWorkspacePath(workspace, directory): string` → `/workspace/<rel>`; realpath containment; outside → `INVALID_DESCRIPTOR`.
- `AgentManifest` + `buildManifest(policy, agents)`.
- `generateOpenCodeConfig(resolved, manifest): string` — exact spec §6.2 shape: `providers.<id>.settings.baseURL = http://127.0.0.1:4097/<providerID>` and `settings.apiKey = resolved.proxyToken`, provider `models`, agents with `system`/`permissions`, `mcp:{}`, absolute guard plugin, no tools.
- `Executor` interface `{ start(): Promise<{ baseURL; headers; ipcDir; socketPath; waitReady(client: ReadinessClient): Promise<void> }>; close(): Promise<void> }`; `ReadinessClient { agent:{list}; plugin:{list}; model:{list} }`.

- [ ] Tests: every reject path; defaults/overrides; registry entries and auth schemes; secrets differ; directory mapping; manifest shape; generated config has no real key, correct provider/agent/mcp/plugin shapes, and parses as JSON.
- [ ] Implement; call validation from `createFoundry` before any host/container work when isolated.
- [ ] Commit `feat(runtime): add isolated config, workspace mapping and generated config`.

---

### Task 2: Container lifecycle, executor, reaper

**Files:**
- Create: `src/runtime/isolated/container.ts`, `src/runtime/isolated/reaper.ts`
- Test: `test/runtime/isolated/container.test.ts`, `reaper.test.ts`

**Interfaces:**
- `ContainerRunner` injected `(args, opts)` with stdout/stderr/code.
- `startContainerSet(resolved, manifest, configContent): Promise<IsolatedContainer>`; `IsolatedContainer { baseURL; headers; ipcDir; socketPath; waitReady(client): Promise<void>; close(): Promise<void> }`.
- `createExecutor(resolved, manifest, configContent): Executor` implements Task 1's interface by composing `startContainerSet` and `waitReady` (fixed readiness cwd `/workspace`).
- `waitReady(client)` polls 100 ms/10 s: guard `active`, agents present, models present.
- `reapOrphans(runner, ownerPID, olderThanMs)` removes labelled resources only when the owner PID is dead.

- [ ] Tests (recording fake): exact args for proxy/agent (`--network none`; IPC `sockets/` bind; workspace bind; read-only rootfs/tmpfs/flags/uid; no published port, no add-host/dns; proxy env-file keys, agent env without); IPC dir outside the workspace (fail closed if not); readiness success/timeout/guard-failed; teardown on success, error, timeout, signal; idempotent close; reaper removes dead-owner resources only and never live-owner ones; proxy liveness (an exited proxy fails boot).
- [ ] Implement; single-flight start; teardown in `finally`.
- [ ] Commit `feat(runtime): add isolated container lifecycle and reaper`.

---

### Task 3: Guard plugin and isolated package build

**Files:**
- Create: `isolated/tsconfig.json`, `isolated/src/guard/policy.ts`, `isolated/src/guard/index.ts`, `isolated/src/plugins/guard/package.json` (`"exports": { ".": "./index.js" }`), `isolated/src/plugins/guard/index.js` (shim re-exporting the built `../../guard/index.js`)
- Add `mise` task `typecheck-isolated`, `build-isolated`
- Test: `test/isolated/guardPolicy.test.ts`, `guardPlugin.test.ts`, `test/isolated/typecheck.test.ts`

**Interfaces:**
- Policy (TypeScript inside `isolated/`, built to JS): `isToolDenied(tool)`, `resolveToolPath(sessionDir, input)`, `isShellDenied(command)`, `scrubEnv(env)`, `gitEnv()`, `patchDenied()`.
- Plugin (`isolated/src/guard/index.ts`) imports the built policy and registers `tool.execute.before`, `permission.evaluate`, `shell.create.before`; `permission.evaluate` never returns `ask` (any ask becomes deny); `tool.execute.before` enforces the per-agent allowlist from a manifest mounted read-only at `/opt/foundry/manifest.json` (matching the agent id) and rewrites/rejects input.
- Host tests import `isolated/src/guard/policy.ts` directly (Vitest handles TS); the plugin unit test uses a fake ctx and asserts hook registration and each decision.

- [ ] Tests: policy denials for `patch`, `cd`, subagent/question, webfetch/websearch/browser/MCP; path escape (`..`, absolute, symlink, sibling prefix); shell deny-list, scrub, Git env (no `include.path`, includes `core.hooksPath`/`fsmonitor`/`credential.helper`); plugin registers all three hooks and its id; `typecheck-isolated` covers `isolated/`.
- [ ] Implement; add the two mise tasks; ensure the plugin package layout is a directory with `package.json` and built JS.
- [ ] Commit `feat(isolated): add guard policy and plugin package`.

---

### Task 4: Image, proxy, build task, smoke

**Files:**
- Create: `isolated/package.json`, `isolated/src/server.ts`, `isolated/src/proxy.ts`, `isolated/Dockerfile`, `isolated/.dockerignore`
- Add `mise` task `isolated-image`
- Test: `test/isolated/proxy.test.ts`, `image.test.ts`

**Interfaces:**
- Server entry: `ServerProcess.start` (spike pattern), password/DB/`config.content`/`config.directory` from env/mounts, `models.fetch:false`, SIGTERM fiber interrupt.
- Relay entry: two listeners in the agent container — Unix `/run/foundry/server.sock` ⇄ `127.0.0.1:4096`, and `127.0.0.1:4097` ⇄ Unix `/run/foundry/proxy.sock` — starting before the server. The server relay performs the host handshake (`FOUNDRY/1 <challenge>` → `FOUNDRY/1 HMAC-SHA256(serverPassword, challenge)`) before piping any bytes, and rejects a missing/invalid handshake. The proxy entrypoint listens on `/run/foundry/proxy.sock`.
- Proxy: `FOUNDRY_ROLE=proxy`; token check; `/<provider>/...` model-path allowlist; no `..`; hop-by-hop strip; per-provider auth (bearer, `x-api-key`+`anthropic-version`, Google `key=`); stream passthrough; Unix socket only.
- Dockerfile: `node:24-bookworm-slim`, git + **ripgrep** + node tooling, npm-installed `@opencode/server@2.4.2`/`effect@4.1.0`, builds `isolated/` (guard policy + plugin + relays/proxy) with the isolated tsc/tsup config, copies both `dist/guard` and `dist/plugins/guard` to `/opt/foundry/`, non-root uid/gid build args, entrypoint role switch. The proxy runs on a per-instance user-defined network (agent stays `--network none`); teardown removes it.

- [ ] Tests: proxy rejects bad token/unknown provider/traversal on the Unix socket, strips token, injects each registry auth scheme, enforces the registry model paths, streams; the server entrypoint and host wiring assert `config.project:false`, `config.claude:false`, the curated `config.directory` and `models.fetch:false`; Dockerfile content pins versions, **copies both `isolated/dist/guard` and `isolated/dist/plugins/guard`** so the shim resolves, and uses non-root; a test loads the copied `/opt/foundry/plugins/guard` entry and asserts id `foundry.guard`; `isolated-image` task exists.
- [ ] Gated smoke (`FOUNDRY_ISOLATED_INTEGRATION=1`): build image, start server with generated config and Basic auth, `/api/info` 200, guard `active`, every configured agent in `agent.list`, every configured model in `model.list`.
- [ ] Commit `feat(isolated): add runner, proxy and image`.

---

### Task 5: Wire isolated mode into Foundry

**Files:**
- Modify: `src/runtime/foundry.ts`, `src/runtime/runtime.ts` (`ClientLike`: `agent`, `plugin`, `model`)
- Test: `test/runtime/foundry.test.ts`, `test/runtime/isolated/wiring.test.ts`

**Interfaces:**
- `ensureHost` isolated: single-flight `Executor.start()`. `Executor.start()` must also return the `serverPassword` (or a ready-made host fetch) plus `ipcDir`/`socketPath`/`networkName`; the host Unix-socket `fetch` calls `assertHostSocketPath` immediately before every connect, performs `performClientHandshake` with the same resolved `serverPassword`, destroys the socket on failure, and then sends HTTP/1.1 with Basic `serverPassword` headers. Pass the fetch to the client, `waitReady(client)`, cache. `close()` calls executor.close() even when the adapted host's close is a no-op.
- `stream`: validate/map `input.directory` **before** `ensureHost`; reject host attachments and **all** caller-supplied `sessionID` in isolated mode; proceed unchanged otherwise.
- The Executor resolves the isolated config exactly once; config generation and proxy env use the same resolved object (same tokens).

- [ ] Tests (fake executor + fake readiness client): headers/baseURL; readiness retries→success and timeout→boot failure before `run.started`; mapping passed to `sessions.create` and `models.list`; outside-workspace fails before start; close tears down; concurrent runs start one executor; embedded/client tests unchanged.
- [ ] Implement; keep the retry/terminal loop untouched.
- [ ] Commit `feat(runtime): run agents in the isolated executor`.

---

### Task 6: Gated container integration and security assertions

**Files:**
- Create: `test/integration/isolated.test.ts`, `test/integration/isolated-stub-provider.mjs`
- Modify: `vitest.integration.config.ts` if a separate gate is needed

**Interfaces:** none public.

- [ ] Separate gate `FOUNDRY_ISOLATED_INTEGRATION=1`, Docker probe, pre-built image, 10-minute timeout. The stub provider is a container attached to the **per-instance user-defined network** (`resolved.networkName`, exposed by the executor), not Docker's default bridge, so its name resolves; remove the stub before `close()` so the network can be deleted.
- [ ] Stub provider choreography (fixed tool-call script): (1) `write` a file in the workspace, (2) `patch` a file (must be denied), (3) `read` `/etc/passwd` (must be denied), (4) `webfetch` a URL (must be denied), (5) final text. Each denial is observed as a tool error, not a crash.
- [ ] Assert: repo `.opencode` plugin marker absent; repo `AGENTS.md` marker absent by running a Node `node:sqlite` query inside the agent container against the DB (read `instruction_state`/`instruction_blob`, same method as the spike); a `$HOME/.claude/CLAUDE.md` marker is absent; guard `active`; readiness saw every configured agent and model; **run `git status` inside the agent container with the guard's Git env and assert it succeeds**; workspace write persists; agent env/args contain no provider key; the agent has no network interfaces beyond loopback, cannot resolve or reach a public URL or the host gateway, while the proxy route works; teardown removes labelled containers and the IPC dir.
- [ ] Commit `test(isolated): add gated container integration`.

---

### Task 7: Docs, threat model, roadmap

**Files:**
- Modify: `docs/guide/runtime.md`, `docs/security/threat-model.md`, `docs/roadmap.md`, `README.md`
- Regenerate `docs/api`

- [ ] Document isolated mode and its honest boundary: no creds/egress outside the proxy, workspace writable, shell arbitrary inside the container, guard limitations, image build task, unsupported features (custom tools, patch, OAuth, attachments, host sessions).
- [ ] Threat model: replace "isolated planned" with the actual boundaries and residuals (workspace secrets, git hooks/config, proxy scope, local API access, orphan containers); keep the per-turn (H7b) and budget (H10) gaps explicit.
- [ ] Roadmap: H7 phase 1 shipped; add H7b; correct H4 to depend on H7b/H10.
- [ ] Run all four checks.
- [ ] Commit `docs: document the isolated executor`.

---

## Self-Review

**Spec coverage:** config/workspace/manifest/generated-config/seam → Task 1; lifecycle/reaper/readiness → Task 2; guard plugin/typecheck → Task 3; image/proxy → Task 4; wiring/close → Task 5; security assertions → Task 6; docs/threat model/roadmap → Task 7.

**Placeholder scan:** No TBD/TODO; image tag is fixed (`foundry/isolated:dev`) and built by a named task.

**Review Focus coverage:** credentials → Task 2/4; outside workspace before start → Task 1/5; teardown/reaper → Task 2; repo inputs/global claude → Task 3/6; readiness fail-closed → Task 2/5; guards/patch/shell honesty → Task 3/6; ports/uid/tmpfs/image → Task 2/4; embedded unchanged → Task 5.
