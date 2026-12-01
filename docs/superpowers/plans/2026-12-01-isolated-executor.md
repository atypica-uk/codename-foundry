# Isolated Executor (H7a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `runtime: { mode: "isolated" }`: a credential-free container on an internal network, a proxy sidecar holding API keys, repo config/instructions suppressed, guard plugins for confinement and denial, and the existing client path.

**Architecture:** Config validation and workspace mapping; a container-CLI adapter (internal network, proxy + agent containers, loopback port, readiness, teardown, reaper); a generated OpenCode config and guard plugin inside the image; the host connects with Basic auth. One container set per `Foundry` instance. The container is the boundary; guards are defense-in-depth.

**Tech Stack:** TypeScript, Node 24, `@opencode/server`/`@opencode/sdk` 2.4.2, `effect` 4.1, Vitest, mise, Docker CLI.

**Spec:** `docs/superpowers/specs/2026-12-01-isolated-executor-design.md`

**Delivery:** 1–2 (config + lifecycle), 3 (guards/config), 4 (image/proxy), 5 (wiring), 6 (gated integration), 7 (docs) as six small PRs.

## Global Constraints

- No comments in `src/` except JSDoc; no new npm runtime deps; container CLI is external; `isolated/` is its own package with its own tsconfig.
- Isolated mode rejects custom tools, `patch`-only policies, OAuth/external credentials, host attachments/sessions, and run directories outside the fixed workspace.
- API keys only, from `proxy.credentials` or provider env on the host; keys reach only the proxy, via a 0600 env-file, never argv or the agent env.
- No caller-supplied network. Always create an internal network; proxy dual-attached for egress; agent port published on `127.0.0.1` only.
- Agent container: read-only rootfs, tmpfs `/tmp` (256 MB), tmpfs HOME/XDG, `--user <host uid>:<gid>`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `/workspace` bind mount, no host env.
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

---

### Task 1: Config, validation, workspace mapping, manifest type, executor seam

**Files:**
- Modify: `src/config/config.ts`, `src/runtime/foundry.ts` (validation only)
- Create: `src/runtime/isolated/config.ts`, `src/runtime/isolated/workspace.ts`, `src/runtime/isolated/manifest.ts`, `src/runtime/isolated/executor.ts`
- Test: `test/runtime/isolated/config.test.ts`, `workspace.test.ts`, `manifest.test.ts`

**Interfaces:**
- `IsolatedRuntimeOptions` (spec §5) added to `RuntimeOptions`.
- `ResolvedIsolatedConfig { image; command; workspace; token; routes; credentials; containerName; proxyName; networkName }`.
- `resolveIsolatedConfig(options, policy, agents): ResolvedIsolatedConfig` — rejects custom tools, `patch`-only agent tool sets, missing keys/routes, OAuth hints, bad workspace (`/`, `$HOME`, non-dir, symlink), unknown providers without an explicit route.
- `mapWorkspacePath(workspace, directory): string` → `/workspace/<rel>`; realpath containment (sibling-prefix and `..` safe); outside → `INVALID_DESCRIPTOR`.
- `AgentManifest` type + `buildManifest(policy, agents)` (tool allowlists, denied defaults).
- `Executor { start(): Promise<{ baseURL; headers; waitReady(client: ReadinessClient): Promise<void> }>; close(): Promise<void> }`; `ReadinessClient { agent:{list}; plugin:{list}; model:{list} }` defined here for Task 5.

- [ ] Tests: every reject path above; defaults and overrides; token/name generation; directory mapping (subdir, `.`, `..`, `/workspace-evil`, symlink escape); manifest shape for the engineer/reviewer tools (`patch` removed/denied).
- [ ] Implement; call validation from `createFoundry` before any host/container work only when mode is isolated.
- [ ] Commit `feat(runtime): add isolated config, workspace mapping and manifest`.

---

### Task 2: Container lifecycle, executor, reaper

**Files:**
- Create: `src/runtime/isolated/container.ts`, `src/runtime/isolated/reaper.ts`
- Test: `test/runtime/isolated/container.test.ts`, `reaper.test.ts`

**Interfaces:**
- `ContainerRunner` injected `(args, opts)` with stdout/stderr/code.
- `startContainerSet(resolved, manifest): Promise<IsolatedContainer>`; `IsolatedContainer { baseURL; headers; close(): Promise<void> }`.
- `waitReady(client)` via Task 1's `ReadinessClient` (poll 100 ms, 10 s), requiring guard `active`, agents present, models present.
- `reapOrphans(runner, instanceIDs, olderThanMs)` removes labelled containers/networks.

- [ ] Tests (recording fake): exact args for network/proxy/agent (internal network; proxy env-file with keys, agent env without; `-p 127.0.0.1::4096`; mount/flags/uid/tmpfs; no host env); port discovery parses `port <container> 4096`; readiness success then timeout → `RUNTIME_BOOT_FAILED`; guard failed state → boot failure; teardown on success, start error, timeout, signal; idempotent close; reaper only removes labelled/stale.
- [ ] Implement; single-flight start; teardown in `finally`.
- [ ] Commit `feat(runtime): add isolated container lifecycle and reaper`.

---

### Task 3: Config generation, guard plugin, isolated typecheck

**Files:**
- Create: `src/runtime/isolated/configFile.ts`, `src/runtime/isolated/guardPolicy.ts`
- Create: `isolated/tsconfig.json`, `isolated/src/plugins/guard/{package.json,index.js}`
- Add `mise` tasks `typecheck-isolated`
- Test: `test/runtime/isolated/configFile.test.ts`, `guardPolicy.test.ts`, `test/isolated/typecheck.test.ts`

**Interfaces:**
- `generateOpenCodeConfig(resolved, manifest): string` — exact shape from spec §6.2 (`providers.<id>.settings.baseURL`, models, placeholder key field, agents with `system`/permissions, `mcp:{}`, `plugins:["/opt/foundry/plugins/guard"]`, no tools).
- Guard pure functions: `isToolDenied(tool)`, `resolveToolPath(sessionDir, input)` (realpath), `isShellDenied(command)`, `scrubEnv(env)`, `gitEnv()`, `patchDenied()`; the plugin wires these to `tool.execute.before`, `permission.evaluate`, `shell.create.before`.
- Guard plugin's `setup` registers hooks and sets a file marker; readiness reads its status via `plugin.list`.

- [ ] Tests: config has no real key, correct provider/model/agent shapes, absolute guard path; perfunctory JSON validity; guard denials for `patch`, `cd`, subagent/question, webfetch/websearch/browser/MCP; path escape (`..`, absolute, symlink, sibling prefix); shell deny-list + scrub + git env; plugin declares its id and registers three hooks (unit-test the wiring with a fake ctx).
- [ ] Implement; add `typecheck-isolated` and make it part of the checks here.
- [ ] Commit `feat(isolated): generate config and add the guard plugin`.

---

### Task 4: Image, proxy, build task, smoke

**Files:**
- Create: `isolated/package.json`, `isolated/src/server.ts`, `isolated/src/proxy.ts`, `isolated/Dockerfile`, `isolated/.dockerignore`
- Add `mise` task `isolated-image`
- Test: `test/isolated/proxy.test.ts`, `image.test.ts`

**Interfaces:**
- Server entry: `ServerProcess.start` (spike pattern), password/DB/`config.content`/`config.directory` from env/mounts, `models.fetch:false`, SIGTERM fiber interrupt.
- Proxy: `FOUNDRY_ROLE=proxy`; token check; `/<provider>/...` model-path allowlist; no `..`; hop-by-hop strip; per-provider auth (bearer, `x-api-key`+`anthropic-version`, Google `key=`); stream passthrough.
- Dockerfile: `node:24-bookworm-slim`, git + node tooling, installs `@opencode/server@2.4.2`, `effect@4.1.0`, builds the Foundry package/plugins, non-root uid/gid build args, entrypoint role switch.

- [ ] Tests: proxy rejects bad token/unknown provider/traversal, strips token, injects each auth scheme, streams; Dockerfile content pins versions, copies the guard plugin to `/opt/foundry/plugins/guard`, uses non-root; `isolated-image` task exists.
- [ ] Gated smoke (`FOUNDRY_ISOLATED_INTEGRATION=1`): build image, start server with generated config and Basic auth, `/api/info` 200, guard active.
- [ ] Commit `feat(isolated): add runner, proxy and image`.

---

### Task 5: Wire isolated mode into Foundry

**Files:**
- Modify: `src/runtime/foundry.ts`, `src/runtime/runtime.ts` (`ClientLike`: `agent`, `plugin`, `model`)
- Test: `test/runtime/foundry.test.ts`, `test/runtime/isolated/wiring.test.ts`

**Interfaces:**
- `ensureHost` isolated: single-flight `Executor.start()`, build client with `baseURL`+Basic headers, `waitReady(client)`, cache. `close()` calls executor.close() even when the adapted host's close is a no-op.
- `stream`: validate/map `input.directory` **before** `ensureHost`; reject host attachments and foreign `sessionID`; proceed unchanged otherwise.

- [ ] Tests (fake executor + fake readiness client): headers/baseURL; readiness retries→success and timeout→boot failure before `run.started`; mapping passed to `sessions.create` and `models.list`; outside-workspace fails before start; close tears down; concurrent runs start one executor; embedded/client tests unchanged.
- [ ] Implement; keep the retry/terminal loop untouched.
- [ ] Commit `feat(runtime): run agents in the isolated executor`.

---

### Task 6: Gated container integration and security assertions

**Files:**
- Create: `test/integration/isolated.test.ts`, `test/integration/isolated-stub-provider.mjs`
- Modify: `vitest.integration.config.ts` if a separate gate is needed

**Interfaces:** none public.

- [ ] Separate gate `FOUNDRY_ISOLATED_INTEGRATION=1`, Docker probe, pre-built image, 10-minute timeout, stub provider as a container on the default network.
- [ ] Assert: repo `.opencode` plugin marker absent; repo `AGENTS.md` marker absent from DB instruction blobs; `$HOME/.claude/CLAUDE.md` absent; guard `active`; denied `patch`/network tool; blocked path escape; shell workdir/env; workspace write persists; agent env/args contain no provider key; agent cannot reach a public URL while the proxy route works; teardown removes labelled containers/network.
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

**Spec coverage:** config/workspace/manifest/seam → Task 1; lifecycle/reaper/readiness → Task 2; config/guards/typecheck → Task 3; image/proxy → Task 4; wiring/close → Task 5; security assertions → Task 6; docs/threat model/roadmap → Task 7.

**Placeholder scan:** No TBD/TODO; image tag is fixed (`foundry/isolated:dev`) and built by a named task.

**Review Focus coverage:** credentials → Task 2/4; outside workspace before start → Task 1/5; teardown/reaper → Task 2; repo inputs/global claude → Task 3/6; readiness fail-closed → Task 2/5; guards/patch/shell honesty → Task 3/6; ports/uid/tmpfs/image → Task 2/4; embedded unchanged → Task 5.
