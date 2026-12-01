# Isolated Executor (H7a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `runtime: { mode: "isolated" }`: a credential-free agent container on an internal network, a proxy sidecar holding provider keys, repo config suppressed, and tool/path/command guards.

**Architecture:** Config validation and a workspace mapper; a container-CLI adapter that creates a network, starts a proxy and an agent container, discovers the published port, polls readiness, and tears down; a generated OpenCode config plus guard plugin; the existing client path connects with Basic auth. The container is per `Foundry` instance.

**Tech Stack:** TypeScript, Node 24, `@opencode/server`/`@opencode/sdk` 2.4.2, `effect` 4.1, Vitest, mise, Docker/Podman CLI.

**Spec:** `docs/superpowers/specs/2026-12-01-isolated-executor-design.md`

**Delivery:** Tasks 1–2 = config/seam + CLI adapter (PR 1). Task 3 = guard/config generation (PR 2). Task 4 = image/runner/proxy (PR 3). Task 5 = runtime wiring (PR 4). Task 6 = gated integration (PR 5). Task 7 = docs/roadmap (PR 6). Each PR is independently reviewed and merged.

## Global Constraints

- No comments in `src/` except JSDoc; no new runtime dependencies outside the image; container CLI is external (docker/podman).
- Isolated mode rejects custom tools, OAuth/external credentials, and run directories outside the fixed workspace.
- Credentials are API keys only, from `proxy.credentials` or provider environment variables on the host; they appear only in the proxy container.
- The agent container gets no host env, only the workspace mount, tmpfs `/tmp`, writable XDG/HOME dirs, a read-only rootfs, the token, and a mounted generated config/dir.
- Server auth is HTTP Basic `opencode:<password>`; the port binds `127.0.0.1` only.
- `config.project: false`, `config.directory` set to a Foundry-owned empty dir, `models.fetch: false`; plugins are absolute image paths.
- Guards never return `ask`; deny `cd`, subagents, question/form and network tools by default.
- Every task ends with `mise run test && mise run typecheck` green and a commit.

## Review Focus

- Credentials never appear in agent-container args/env; only the proxy gets them.
- A run directory outside the workspace fails before any container starts.
- Teardown runs on every path, including partial startup and container crash.
- Repo config/plugins/AGENTS are not loaded; global instructions come from the curated empty dir.
- Readiness is polled; a slow/never-ready server becomes `RUNTIME_BOOT_FAILED`, not a hang.
- Guards deny path traversal/symlink escapes, blocked commands, `cd`, subagents and `ask`.
- The agent container cannot reach the internet except through the proxy.
- Host `Foundry` API/behaviour is unchanged for embedded/client modes.

---

### Task 1: Isolated config, validation, workspace mapping, seam

**Files:**
- Modify: `src/config/config.ts`, `src/runtime/foundry.ts`
- Create: `src/runtime/isolated/config.ts`, `src/runtime/isolated/workspace.ts`, `src/runtime/isolated/executor.ts`
- Test: `test/runtime/isolated/config.test.ts`, `test/runtime/isolated/workspace.test.ts`

**Interfaces:**
- `IsolatedRuntimeOptions` as in spec §5; `RuntimeOptions` union gains it.
- `resolveIsolatedConfig(options, descriptorSummary): ResolvedIsolatedConfig` (image, command, workspace absolute, token, proxy routes/credentials, mounted paths).
- `mapWorkspacePath(workspace, directory): string` → `/workspace/<relative>`; throws `INVALID_DESCRIPTOR` when outside.
- `Executor` interface `{ start(): Promise<{ baseURL: string; headers: Record<string,string> }>; close(): Promise<void> }` consumed by Task 5.

- [ ] Tests: config defaults/overrides; custom tools rejected with `INVALID_DESCRIPTOR`; missing provider credentials rejected; OAuth/external unsupported; workspace outside fails; mapping handles subdirs, `.`/`..`, sibling prefix (`/work` vs `/workspace-evil`), and rejects symlink escapes via `realpath`.
- [ ] Implement the modules; validate at `createFoundry` before any host work when mode is isolated; leave embedded/client untouched.
- [ ] Commit `feat(runtime): add isolated executor configuration and workspace mapping`.

---

### Task 2: Container CLI adapter and lifecycle

**Files:**
- Create: `src/runtime/isolated/container.ts`
- Test: `test/runtime/isolated/container.test.ts`

**Interfaces:**
- `ContainerCommand` runner injected (`(args, opts) => Promise<{code, stdout, stderr}>`) so tests use a fake.
- `startIsolatedContainer(resolved, manifest): Promise<IsolatedContainer>` and `IsolatedContainer.close()`.
- Lifecycle exactly spec §6.5: network create → proxy start and network attach → agent start → port discovery (`port 4096`) → readiness (Task 5 uses a poller; this task exposes `waitReady` hook).

- [ ] Tests with a recording fake: network/container names, proxy env holds keys and agent env does not, workspace mount, tmpfs, read-only rootfs, cap-drop/no-new-privileges, `127.0.0.1` port bind, image and command, no host env passthrough; teardown on success, start failure, timeout, and signal; missing daemon/image → `RUNTIME_BOOT_FAILED`.
- [ ] Implement; always run teardown in `finally`.
- [ ] Commit `feat(runtime): add isolated container lifecycle`.

---

### Task 3: Generated config, agent manifest, guard plugin

**Files:**
- Create: `src/runtime/isolated/configFile.ts`, `src/runtime/isolated/manifest.ts`, `src/runtime/isolated/guard.ts`
- Test: `test/runtime/isolated/configFile.test.ts`, `guard.test.ts`, `manifest.test.ts`

**Interfaces:**
- `generateOpenCodeConfig(config): string` — providers pointed at `http://proxy:PORT/<providerID>` with placeholder keys, `agents` (`system`, `description`, `mode`, `model`, `permissions`), no `tools` field, no mcp/project plugins.
- `generateManifest(config): string` — per-agent tool allowlists and capability policy for the guard.
- Guard policy functions: `isToolAllowed(manifest, agent, tool)`, `resolveWorkspacePath(cwd, input)`, `isCommandAllowed(policy, argv)`, `scrubEnv(env)`, `isDeniedTool(tool)` (`cd`, subagent/task, question/form, webfetch/websearch by default).

- [ ] Tests: generated config contains no real key, correct proxy URLs/agents/permissions, no repo plugin paths; manifest round-trips; guard denies `../` and absolute escapes, symlink escapes, blocked commands, `cd`, subagents/forms/network; allows in-workspace reads/writes and allowlisted commands; env scrub removes `GIT_*`/`SSH_*`/keys.
- [ ] Implement pure functions now; the plugin wiring lands with the image task.
- [ ] Commit `feat(isolated): generate config and guard policy`.

---

### Task 4: Runner/proxy image and plugin package

**Files:**
- Create: `isolated/package.json`, `isolated/src/server.ts`, `isolated/src/proxy.ts`, `isolated/src/plugins/guard/package.json`, `isolated/src/plugins/guard/index.js`, `isolated/Dockerfile`, `isolated/.dockerignore`
- Test: `test/isolated/image-config.test.ts` (pure), `test/isolated/proxy.test.ts` (local upstream)

**Interfaces:**
- Server entry: `ServerProcess.start` per spike (`Effect.runFork(Effect.scoped(...))`), password from env, `config.content` from mounted JSON, `config.directory` from mounted curated dir, `config.project:false`, `models.fetch:false`, DB `/tmp/opencode/state.db`; SIGTERM interrupts.
- Proxy entry: `FOUNDRY_ROLE=proxy`, token check, `/<providerID>/...` routing, credential injection from env, streaming passthrough.
- Dockerfile: `node:24-bookworm-slim`, non-root uid 1000, installs `@opencode/server@2.4.2`/`effect@4.1.0`, builds the Foundry package/plugins, entrypoint selects role.

- [ ] Tests: proxy rejects bad token/unknown provider, strips prefix, injects auth, streams chunks; server config generation matches mounted files; Dockerfile pins versions and non-root.
- [ ] Gated smoke (`FOUNDRY_INTEGRATION=1` + docker): build image, start server with generated config, hit `/api/info` with Basic auth.
- [ ] Commit `feat(isolated): add runner and proxy image`.

---

### Task 5: Wire isolated mode into `Foundry`

**Files:**
- Modify: `src/runtime/foundry.ts`, `src/runtime/runtime.ts`
- Test: `test/runtime/foundry.test.ts`, `test/runtime/isolated/readiness.test.ts`

**Interfaces:**
- `ensureHost` for isolated: start `Executor`, build `Host` via `adaptClientToHost` with Basic auth headers, poll `agent.list`/`plugin.list` (timeout 10 s), cache host.
- `stream`: map `input.directory` through `mapWorkspacePath`; `validateModels` uses the host as usual; `close()` calls executor.close().

- [ ] Tests with a fake executor/client: baseURL+headers used; readiness poll retries then succeeds; timeout → `RUNTIME_BOOT_FAILED` before `run.started`; directory mapping passed to session create and model check; close tears down; embedded/client unchanged.
- [ ] Implement; keep the existing attempt loop untouched.
- [ ] Commit `feat(runtime): run agents in the isolated executor`.

---

### Task 6: Gated container integration and security assertions

**Files:**
- Create: `test/integration/isolated.test.ts`
- Modify: `test/integration/env.ts` if needed

**Interfaces:** none public.

- [ ] Gated by `FOUNDRY_INTEGRATION=1` and a docker availability probe; skipped otherwise.
- [ ] Build/start the image via the executor; assert: repo `.opencode` plugin marker not run; repo `AGENTS.md` marker absent from the DB instruction blobs; workspace write persists on the host; a blocked path and command are denied by the guard; agent container env has no provider key (inspect via exec); agent cannot reach a public URL while the proxy route works (use a stub upstream); teardown removes containers/network.
- [ ] Commit `test(isolated): add gated container integration`.

---

### Task 7: Docs, threat model, roadmap

**Files:**
- Modify: `docs/guide/runtime.md`, `docs/security/threat-model.md`, `docs/roadmap.md`, `README.md` if needed
- Regenerate `docs/api`

- [ ] Document isolated mode: config, image contract, credentials, capabilities, what it protects and does not (repo writable, proxy key live for the run, budgets absent), and the safe-default follow-up (H4).
- [ ] Threat model: replace "isolated planned" with the actual boundaries; keep the budget gap explicit (H10).
- [ ] Roadmap: mark H7 phase 1 shipped; add H7b for per-turn capabilities; keep H4 dependent on H7 (phase 1).
- [ ] Run `mise run test && mise run typecheck && mise run test-examples && mise run docs-check`.
- [ ] Commit `docs: document the isolated executor`.

---

## Self-Review

**Spec coverage:** config/mapping/seam → Task 1; lifecycle → Task 2; config/manifest/guards → Task 3; image/proxy → Task 4; wiring → Task 5; security/integration → Task 6; docs/threat model/roadmap → Task 7. Phase 2 (per-turn) and budgets are explicitly out.

**Placeholder scan:** No TBD/TODO; image tag/version values are named as defaults to pin during Task 4.

**Review Focus coverage:** credentials only proxy → Task 2 tests; outside workspace → Task 1; teardown → Task 2; repo inputs → Tasks 3/6; readiness → Task 5; guards → Task 3/6; no internet → Task 6.
