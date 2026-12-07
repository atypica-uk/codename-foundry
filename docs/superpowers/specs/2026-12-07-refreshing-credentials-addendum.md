# Refreshing Credential Sources — Addendum

**Date:** 2026-12-07
**Status:** Proposed
**Roadmap item:** F16 / issue #127
**Source:** [issue #127](https://github.com/atypica-uk/foundry/issues/127); [plugin contract design](2026-12-07-plugin-contract-design.md)

This addendum fixes the delivery mechanism for the refreshing `CredentialSource`
in the plugin contract. It does not change the contract's public types.

## Intent

The isolated proxy accepts static API keys only. Providers that mint short-lived
tokens (for example Vertex AI with application default credentials) cannot be
used for long runs: a token minted at startup expires, and there is no way to
refresh it. This addendum adds a host-side credential source, a non-restarting
refresh path, and plugin provider routes so a token-based provider can be
configured without editing core.

## Goals

- `runtime.proxy.credentials[providerID]` and `ProviderRoute.credential` accept
  `CredentialSource` (a static string or a host-side `getToken` source).
- Plugin `providerRoutes` become active in isolated mode; the registry < plugin
  route < explicit runtime override precedence is implemented.
- The host resolves the initial token before the proxy starts, refreshes it at
  half the remaining lifetime, and delivers it without restarting the agent.
- Real tokens stay on the host and in the proxy; the agent sees only the
  per-instance proxy token.
- A failed refresh fails affected requests as `MODEL_UNAVAILABLE`, not the
  executor.
- Static keys keep their current behaviour.

## Non-Goals

- A separate broker sidecar or a per-call credential budget.
- Provider wire-protocol translation.
- OAuth login flows inside Foundry; a source is caller-supplied host code.
- Brokered tools (#128) and execution of plugin tools.

## Delivery: credentials file

The host writes `secrets/credentials.json` under the executor-owned IPC
directory (mode `0600`, `secrets/` mode `0700`) and atomically replaces it on
refresh. The `secrets/` directory is bind-mounted **only** into the proxy
container at `/run/foundry-secrets`; the agent container mounts only `sockets/`
at `/run/foundry`, so it cannot read the file. The proxy reads the file per
request, which makes a refresh visible without a signal, control endpoint or
restart.

The proxy environment keeps the proxy token and routes. Credentials are no
longer serialized into `FOUNDRY_CREDENTIALS`; it receives
`FOUNDRY_CREDENTIALS_FILE=/run/foundry-secrets/credentials.json`. The proxy still
supports `FOUNDRY_CREDENTIALS` for tests and compatibility when no file is set.

Startup validation reads the initial file. At request time, a missing credential
for a route with non-`none` auth returns HTTP 400 with
`{"error":"model credential unavailable"}`. Foundry's classifier maps that body
to `model_unavailable` before the generic 4xx rule, so the run falls back or
fails `MODEL_UNAVAILABLE` as documented.

## Credential resolution and refresh

- Shape validation stays synchronous in `resolveIsolatedConfig`; it resolves
  routes and stores the selected source per provider.
- The executor resolves the initial value before starting the proxy. A failure
  is `MODEL_UNAVAILABLE`, preserved by the executor wrapper rather than
  normalized to `RUNTIME_BOOT_FAILED`.
- A source with `expiresAt` is refreshed at half the remaining lifetime, with a
  small floor and a serialized per-provider chain so concurrent refreshes cannot
  lose writes. A source without `expiresAt` is treated as static for the run.
- A failed refresh removes that provider's credential from the file. The next
  request fails `MODEL_UNAVAILABLE`; the executor and other providers keep
  running. A refresh timer is cleared on `close()`.
- The gateway route and auth scheme come from the plugin route or the built-in
  registry; the source returns only a token. This keeps #127's `scheme`/`header`
  idea unnecessary.

## Provider routes

- `resolvePlugins` accepts `providerRoutes` in isolated mode; embedded/client
  still reject them, and brokered tools remain rejected until #128.
- Route precedence per providerID: built-in registry, then a plugin route, then
  explicit `runtime.proxy.providerBaseURLs`/`credentials`. Auth and model paths
  come from the plugin route/registry; the runtime override changes base URL and
  credential.
- A plugin route may add a provider outside the registry; an unlisted provider
  reached only through `providerBaseURLs` keeps the bearer/`*` synthesis.
- A route for a providerID not referenced by the policy/agents is inert and
  does not call `getToken`.

## Security

Protected: the agent never sees real provider tokens; the credentials file is
host/proxy-only; the proxy still enforces routes and model paths. Residual: the
proxy can use a refreshed key for any allowed path while the run lives; a
compromised host or proxy can read the file; a refresh callback is trusted host
code and must not log tokens. Update `SECURITY.md` and the threat model.

## Tests

- Unit: source shape, static/source mix, initial failure, half-life scheduling,
  serialized refresh, refresh failure removes only that provider, timer close,
  no `getToken` for an inert route, route precedence, proxy file read and
  missing-credential body.
- Container: credentials file mode/mount, agent cannot see the secrets dir,
  env-file contains no real keys, proxy reads a rewritten file.
- Gated isolated: a stub source and a stub upstream that rejects an expired
  token; the fresh token succeeds after refresh, without an agent restart.
- Docs: runtime guide, `SECURITY.md`, threat model.
