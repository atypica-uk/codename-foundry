# Automatic Orphan Reaping — Addendum

**Date:** 2026-12-05
**Status:** Accepted
**Follow-up:** FUP-1
**Supersedes:** [Isolated executor design](2026-12-01-isolated-executor-design.md), only where it says startup does not invoke the reaper and that `foundry-ipc-*` directories are not reaped.

---

## 1. Why

A hard kill or crash can leave labelled containers, networks and a
`foundry-ipc-*` directory behind. The IPC directory contains `proxy.env` with
provider keys, so leaving it indefinitely is a credential-hygiene problem, not
just clutter. The reaper already removed dead-owner containers and networks, but
nothing invoked it, and it did not remove IPC directories.

## 2. Decision

The first isolated executor start in a `Foundry` runs a best-effort reap before
creating any new containers:

- Remove labelled containers and networks whose `foundry.owner` PID is dead
  (24 h age fallback when the label is missing).
- Remove `foundry-ipc-*` directories whose recorded owner is dead.
- If an IPC directory has no valid owner file, remove it only when older than
  24 h, and only when it contains its `sockets/` directory plus a Foundry marker
  file (`proxy.env`, `opencode.json`, `manifest.json`, `server-password` or
  `control-token`). The active workspace, and any directory containing it, is
  never reaped.
- Never remove resources belonging to the current process.

The result reports `containers`, `networks` and `ipcDirs`.

## 3. IPC ownership

`createIpcDirectory` writes a mode-`0600` `owner` file containing the owning host
PID. The file is not mounted into either container; only the `sockets/`
subdirectory is. The reaper reads at most 64 bytes from the file and ignores
malformed or oversized files, falling back to directory age.

## 4. Failure behaviour

Reaping is best-effort and must not fail startup. Container list/remove,
filesystem scan and `rm` failures are ignored. A reaper failure in the Foundry
startup path is caught; the executor still starts. The reaper uses a short
per-command timeout (3 s), so a hung container daemon delays startup only
briefly rather than for the normal 60 s command timeout. It is bounded, not
non-blocking: filesystem scanning and recursive removal run synchronously.

## 5. Limits

- A live PID that was reused by an unrelated process can prevent an old IPC
  directory from being reaped until that process exits. The current process and
  live owners with a valid `owner` file are never removed.
- A directory with a malformed or oversized owner file and a recent mtime is
  left alone. A directory with no valid owner file is assumed abandoned after
  24 hours, including a pre-upgrade Foundry process still running from before
  owner files existed.
- Reaping is not a security boundary and does not make the host crash-safe; it
  reduces the window in which provider keys sit on disk.

## 6. Tests

Covered by reaper unit tests (dead/live/current owners with aged directories,
malformed and oversized owner files, age fallback, unrelated `foundry-ipc-*`
directories without a signature, symlinks, workspace exclusion) and container
tests (owner file contents and mode), plus wiring tests that reaping resolves
before executor start and that a reaper failure does not block startup.
