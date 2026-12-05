# Isolated Executor — Known Gaps

Follow-ups recorded when H7a (isolated executor phase 1) and H7b (per-turn
capabilities) landed, so they are not lost with the execution ledgers. IDs are
stable; move an item to the roadmap (or close it here) when it is scheduled or
fixed.

| ID | Gap | Source | Size |
| --- | --- | --- | --- |
| FUP-3 | Recursive `rm` conservatively denies quoted literal paths containing `$` or a backtick, alongside shell expansions. | H7a rm hardening | S |
| FUP-4 | The gated test's guard coverage: the positive instruction control uses the API-managed entry path; `patch` denial is direct-hook (the model catalog lacks `patch`), not a real model turn. H7b's capabilities test adds a scripted-provider turn through the real tool pipeline; that turn adds a `write` denial, while `patch` remains direct-hook. | H7a Task 6 review; H7b Task 5 | S |
| FUP-5 | The image lacks `pnpm` and `mise`, so an agent cannot run this repo's native test task in isolation. Add them or document the limitation in the guide. | H7a Task 4/6 reviews | S |
| FUP-6 | Cold image build timeout is 540 s inside a 600 s test; a slow build leaves little margin. Raise the test timeout or shorten the build. | H7a Task 6 review | S |
| FUP-7 | Host and image handshake helpers are duplicated (separate builds). The control server and guard share the image `capabilityState.ts`, but the host control client still duplicates the session-ID regex from that schema. Keep them in lockstep with a protocol vector or share a generated source. | H7a Task 5 review; H7b Task 2/5 | S |
| FUP-8 | Custom/unknown provider routes use a `*` model-path allowlist under their base URL, so the proxy token can call any path there. Narrow this or document it more loudly. | H7a Task 7 review | S |
| FUP-9 | `host.docker.internal` is not configured by the executor; the Ollama example only works if the host resolves it. | H7a Task 7 review | S |
| FUP-12 | Podman parity is a follow-up; the command is pluggable but Docker is the tested path (egress network name is `bridge`). | H7a spec §3/§10 | M |
| FUP-13 | The image rebuild label hashes `isolated/` only; host `src/runtime/isolated` changes do not invalidate the cache. Include them in the hash. | H7a Task 6 review | S |
| FUP-14 | Shell deny-list remains best-effort (`find -delete`, loops); accepted, but the guide must keep saying so. Per-turn path caps also do not constrain shell, so a read-only turn must pair them with `allowShell: false`. | H7a spec §7; H7b Task 5 | — |
| FUP-17 | Per-turn capability state is agent-writable: the agent can read the control token and delete or rewrite `/run/foundry/state/caps/<session>.json`, falling back to the manifest baseline. Accepted as defense-in-depth, not a boundary; do not rely on caps against a compromised agent. | H7b spec §8; Task 5 | — |
| FUP-18 | Repository capture keeps host and image copies of the capture/validation modules (the image module cannot import host code), so they must stay structurally compatible. The host client and control server `captureTimeoutMs` must be configured to the same value; the image server silently uses its 15 s default when unconfigured. The server also does not abort an in-flight capture when the client disconnects; it continues inside the jail until the capture deadline. | H9 Task 2 review | S |
| FUP-19 | Repository capture is best-effort, not tamper-evident. The agent owns the workspace and can rewrite history, hide changes with `.gitignore`/`.git/info/exclude`, set index flags, or alter Git's output inside the jail; it can also read the control token and call the endpoint itself. Captured `status`/`diff` can contain secrets. Keep this limitation documented and never treat `RepoState` as attestation. | H9 spec §8; H9 Task 5 | — |
| FUP-20 | A command timeout/abort tears down the shared isolated executor, so any concurrent run on the same Foundry is also aborted. Runs are effectively sequential. | H8a Task 2 review | S |
| FUP-21 | `effect` 4.2 cannot be adopted while `@opencode/server` 2.4.3 still depends on `effect` 4.1.0: mixed Effect versions make `ServerProcess.start`'s type incompatible with `Effect.gen`. Revisit when the server dependency moves to 4.2. | Dependabot #90 | S |

## Closed

| ID | Gap | Outcome | Closed by |
| --- | --- | --- | --- |
| FUP-1 | Wire the orphan reaper into startup and reap `foundry-ipc-*` directories (they contain `proxy.env` with provider keys). The helper exists and is tested but is not called. | Isolated startup now reaps dead-owner containers/networks and `foundry-ipc-*` directories. Each IPC directory records its owner PID in a mode-`0600` `owner` file; reaping skips the current or a live owner and falls back to a 24 h age check when no valid owner file exists. A directory must contain `sockets/` plus a Foundry marker file, and the active workspace is never reaped. Reaping is bounded and best-effort; failures do not fail startup. | FUP-1 (#92) |
| FUP-2 | Proxy client-close cleanup is partial: a client that sends a complete request and then disconnects can leave the upstream response downloading. | Client close now explicitly destroys both the upstream request and any in-flight upstream response, including after a complete request. A streaming-disconnect regression test covers the behaviour; on Node 24 the request destroy already closed the response in the tested case, so the response destroy is defensive. | FUP-2 (#95) |
| FUP-10 | Proxy readiness checks socket existence, not `stat().isSocket()`, and does not bound the Unix socket path length. On macOS a long `TMPDIR` makes the isolated wiring tests fail with `EINVAL` when binding the test socket; `TMPDIR=/tmp` is the current workaround. | Proxy readiness now requires a Unix socket, and IPC directory selection rejects socket paths over 100 bytes and tries the next root. The tests now use short `/tmp` roots, so the `TMPDIR=/tmp` workaround is no longer needed. Added regular-file, overlong-path and root-fallback tests. | FUP-10 (#95) |
| FUP-11 | Empty `permissions` still means allow-all (documented). Confirm this is the intended contract. | Confirmed and changed for isolated mode: omitted or empty `permissions` now derives allow rules from the effective `tools` allowlist, `permissions: []` is treated as omitted, and no `tools` means no executable tools. Embedded remains allow-all by design (H5 documents the trade-off). | H4 (#69, #70) |
| FUP-15 | `run.started` is emitted zero times for a pre-start abort; docs state it is once per run. | A run that is aborted after successful preparation but before the first attempt now emits `run.started` before the aborted terminal result. | FUP-15 (#95) |
| FUP-16 | Orchestration failure paths other than `run.failed` do not copy `kind`/`retryable`. | A terminal `run.completed` with `status: "failed"` now propagates the underlying error's code, message, details, kind and retryable flag. | FUP-16 (#95) |
