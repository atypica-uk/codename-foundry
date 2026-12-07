# Refreshing Credential Sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Accept `CredentialSource` for isolated provider credentials, activate plugin provider routes, resolve and refresh tokens host-side, and deliver them to the proxy through a host-only credentials file.

**Architecture:** `resolveIsolatedConfig` merges registry, plugin routes and runtime overrides and stores the selected source per provider. A small credentials module resolves initial values and refreshes at half life. The container set writes `secrets/credentials.json` (mounted only into the proxy), and the proxy reads it per request. A missing credential returns a model-unavailable-shaped 400.

**Tech Stack:** TypeScript (ESM, strict), Vitest, mise.

**Spec:** `docs/superpowers/specs/2026-12-07-refreshing-credentials-addendum.md`; plugin contract design; issue #127.

**Delivery:** four delivery tasks plus verification.

## Global Constraints

- `runtime.proxy.credentials` is `Record<string, string | CredentialSource>`; plugin `ProviderRoute.credential` is the same source type.
- Provider routes are active in isolated mode; embedded/client still reject them, and brokered tools remain rejected.
- Precedence: built-in registry < plugin route < explicit `providerBaseURLs`/`credentials`.
- Initial token failure is `MODEL_UNAVAILABLE`, never wrapped as `RUNTIME_BOOT_FAILED`.
- Refresh at half the remaining lifetime; a failed refresh removes only that provider's credential. Timers stop on `close()`.
- Credentials live in `secrets/credentials.json`, mode 0600, `secrets/` mode 0700, mounted only into the proxy. The agent container never mounts it.
- Static keys and the existing `FOUNDRY_CREDENTIALS` test path keep working.
- Missing credential for a configured non-`none` route returns HTTP 400 `{"error":"model credential unavailable"}` so the classifier returns `model_unavailable`.
- No new dependencies; no comments beyond JSDoc; public API changes carry JSDoc and regenerated docs.

## Review Focus

- A static key, a `getToken` source, and a runtime override mix without serializing a real token into the agent container or generated config.
- The initial `getToken` runs before the proxy starts; a rejection is `MODEL_UNAVAILABLE`, not a boot failure.
- A refresh before expiry replaces the file atomically; a failed refresh makes only that provider fail `MODEL_UNAVAILABLE`.
- An inert route never calls `getToken`; a route/tool in the wrong mode still fails before startup.
- The proxy reads the rewritten file per request; the agent cannot read `secrets/`; timers are cleared on close.

---

### Task 1: Credential source types, route merging and validation

**Files:**
- Modify: `src/config/config.ts`, `src/loader/loadConfig.ts`, `src/plugins/resolve.ts`, `src/runtime/isolated/config.ts`
- Test: `test/config/loadConfig.test.ts`, `test/plugins/resolve.test.ts`, `test/runtime/isolated/config.test.ts`

**Interfaces:**
- `IsolatedRuntimeOptions.proxy.credentials?: Record<string, string | CredentialSource>`.
- `ResolvedIsolatedConfig.credentials: Record<string, string | CredentialSource>`.
- `resolveIsolatedConfig(options, policy, agents, tools = [], pluginRoutes: readonly ProviderRoute[] = [])`.
- `resolvePlugins` accepts providerRoutes in isolated mode and returns them; still rejects brokered tools in all modes and both in embedded/client.
- Merge per provider: registry < plugin route < explicit baseURL/credentials. Auth/modelPaths from the route/registry; explicit runtime only changes baseURL/credential. Unlisted providers with only `providerBaseURLs` keep bearer/`*`.
- `loadConfig` validates `proxy.credentials` as strings or `{ getToken: function }`; no `stringRecord` only.

- [ ] **Step 1: Write failing tests** for a static string, a source, a plugin route (bearer/header/query/none), precedence with runtime overrides, an unlisted provider, an inert route not calling `getToken`, and `resolvePlugins` isolated route acceptance.
- [ ] **Step 2: Run** `mise run test -- test/runtime/isolated/config.test.ts test/plugins/resolve.test.ts test/config/loadConfig.test.ts`; expect failures.
- [ ] **Step 3: Implement** the type changes, route merge and validation.
- [ ] **Step 4: Run** the tests and `mise run typecheck`.
- [ ] **Step 5: Commit** `feat: accept plugin provider routes and credential sources`.

---

### Task 2: Credential resolver and refresher

**Files:**
- Create: `src/runtime/isolated/credentials.ts`
- Test: `test/runtime/isolated/credentials.test.ts`

**Interfaces:**
- `resolveCredentialValues(sources: Record<string, string | CredentialSource>, options?: { signal?: AbortSignal }): Promise<{ values: Record<string, string>; expiries: Record<string, Date | undefined> }>`.
- `startCredentialRefresh(input: { sources; values; expiries; write(values): void; now?; setTimer?; clearTimer? }): { close(): void }`.
  - Half the remaining lifetime, floor 1 s; serialize per provider; a failed refresh removes that provider and writes; no retry; `close` clears timers.
- A source without `getToken` is a static string; an inert provider never calls `getToken`.
- Initial rejection is `FoundryError` `MODEL_UNAVAILABLE` naming the provider.

- [ ] **Step 1: Write failing tests** for static values, initial source values, rejection, half-life delay, a refresh replacing the value, a failed refresh removing one provider, serialized overlapping refreshes, and close clearing timers (fake timers).
- [ ] **Step 2: Run** `mise run test -- test/runtime/isolated/credentials.test.ts`; expect failures.
- [ ] **Step 3: Implement** the module.
- [ ] **Step 4: Run** the tests and typecheck.
- [ ] **Step 5: Commit** `feat: resolve and refresh isolated credentials`.

---

### Task 3: Credentials file, proxy reload and missing-credential mapping

**Files:**
- Modify: `src/runtime/isolated/container.ts`, `isolated/src/proxy.ts`
- Test: `test/runtime/isolated/container.test.ts`, `test/isolated/proxy.test.ts`

**Interfaces:**
- The container creates `secrets/` (0700) and writes `secrets/credentials.json` (0600) before the proxy starts; the proxy mounts `secrets/` read-only at `/run/foundry/secrets`; the agent does not.
- `generateProxyEnvironment` no longer writes `FOUNDRY_CREDENTIALS`; it writes `FOUNDRY_CREDENTIALS_FILE=/run/foundry/secrets/credentials.json`. Tests may still use `FOUNDRY_CREDENTIALS`.
- The container starts the refresher and writes updates atomically; `close()` stops it.
- `ProxyConfig` gains `credentialsFile?: string`; `proxyConfigFromEnvironment` reads it; `matchRoute` reads the file per request; a missing credential for non-`none` auth returns 400 `{"error":"model credential unavailable"}`.
- `validateProxyConfig` validates the initial file when present.

- [ ] **Step 1: Write failing tests** for env-file contents, the secrets mount and file mode, agent not mounting secrets, proxy reading a rewritten file, and the 400 body for a missing credential.
- [ ] **Step 2: Run** the tests; expect failures.
- [ ] **Step 3: Implement** the file, mount, proxy read and error.
- [ ] **Step 4: Run** the tests and typecheck.
- [ ] **Step 5: Commit** `feat: deliver isolated credentials through a proxy-only file`.

---

### Task 4: Foundry wiring, route activation and initial error preservation

**Files:**
- Modify: `src/runtime/foundry.ts`
- Test: `test/runtime/isolated/wiring.test.ts`

**Interfaces:**
- `createFoundry` passes `resolvedPlugins.providerRoutes` to `resolveIsolatedConfig`.
- `ensureExecutor` preserves `MODEL_UNAVAILABLE` from initial credential resolution instead of wrapping it as `RUNTIME_BOOT_FAILED`.
- `createExecutor`/`startContainerSet` get the credentials sources and write the file.
- Existing `getToken` sources in `runtime.proxy.credentials` are wired through the same path.

- [ ] **Step 1: Write failing tests** with a fake executor/source: a static key still works, a source resolves before start, a source rejection is `MODEL_UNAVAILABLE`, and a plugin route is accepted in isolated mode.
- [ ] **Step 2: Run** the tests; expect failures.
- [ ] **Step 3: Implement** the wiring.
- [ ] **Step 4: Run** the tests and typecheck.
- [ ] **Step 5: Commit** `feat: wire credential sources through the isolated executor`.

---

### Task 5: Docs, security and gated proof

**Files:**
- Modify: `docs/guide/runtime.md`, `SECURITY.md`, `docs/security/threat-model.md`, `test/integration/isolated.test.ts`

**Interfaces:**
- Runtime guide: credential sources, refresh semantics, file/mount, failure mode, static keys.
- `SECURITY.md` and threat model: host/proxy token handling, file scope, refresh callback trust, failed refresh.
- Gated test: a stub token source and a stub upstream that rejects an expired token; the refreshed token succeeds without an agent restart.

- [ ] **Step 1: Update the docs and write the gated test.**
- [ ] **Step 2: Run** `mise run docs`, `git add docs/api`, `mise run docs-check`.
- [ ] **Step 3: Commit** `docs: document refreshing credential sources`.

---

### Task 6: Full verification

- [ ] **Step 1: Run** `mise run install && mise run test`.
- [ ] **Step 2: Run** `mise run typecheck && mise run build && mise run test-examples`.
- [ ] **Step 3: Run** `mise run pack-smoke && mise run docs-check`.
- [ ] **Step 4: Run** `git status --short`; only intended files and generated `docs/api` are present.
- [ ] **Step 5: Commit** any final fixes, or leave the branch clean for review.
