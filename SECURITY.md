# Security Policy

Foundry runs AI agents that can read and modify files and call tools on the host
it uses — your machine in embedded mode, the remote server's in client mode. It
is a framework, **not a sandbox**. Before running it against a repository you do
not control, read the [threat model](docs/security/threat-model.md).

## Supported versions

Foundry is pre-1.0. Only the latest `main` is supported; security fixes land
there. There are no backports or long-term support branches.

## Reporting a vulnerability

Use GitHub's **private security advisory** flow:

<https://github.com/atypica-uk/codename-foundry/security/advisories/new>

Do not open a public issue for a suspected vulnerability. Private reporting must
be enabled by a repository maintainer; it is on the release checklist. If the
advisory form is unavailable, open a public issue that asks a maintainer to
enable private reporting **without disclosing any vulnerability details**, then
continue privately.

Please include:

- the affected commit or version;
- the runtime mode (`embedded` or `client`), model policy and agent/tool setup
  needed to reproduce;
- what an attacker controls (for example, the target repository contents);
- the impact and, if possible, a minimal reproduction.

Reports are handled on a best-effort basis. There is no bug bounty, and no
response-time guarantee. Credit is given in the advisory unless you ask
otherwise.

## In scope

- Foundry's own code: descriptors, the bridge plugin, runtime, orchestration,
  loaders and default configurations.
- The documented defaults themselves, including implicit allow-all permissions
  and the loading of project-scoped OpenCode configuration, plugins or MCP
  servers from the run directory and its ancestors.
- Behaviours that are unsafe in a way the documentation does not disclose.
- Documentation that materially misleads users about a security boundary.

## Out of scope

- Vulnerabilities in OpenCode, model providers, models or third-party plugins;
  report those upstream. Flaws in how Foundry loads or constrains them remain
  in scope.
- Malicious or incorrect content produced by a model (prompt injection payloads
  themselves are not a vulnerability in Foundry).
- Deliberate choices beyond the documented defaults: giving the agent unrelated
  secrets, broadening tool or permission access unnecessarily, or running
  against an untrusted directory without accepting the risks in the threat
  model.
- The correctness or safety of agent output, including code the agents write.

## Current posture

The embedded runtime executes in the caller's process with the caller's
filesystem, environment and credentials. Agents that omit `permissions` default
to allow-all so headless runs do not block on prompts. OpenCode also loads
project-scoped configuration, plugins and MCP servers from the run directory
**and its ancestors**; Foundry's tool and permission settings do not constrain
those, and they execute with the caller's privileges. Partial permission lists are unsafe in headless
runs: unmatched actions become `ask`, which Foundry cannot answer.

There is no sandbox, filesystem jail, network isolation or credential broker;
the planned isolated executor (roadmap H7) is not implemented.

If you need isolation today, run Foundry inside a disposable environment you
control, inspect the target repository's OpenCode configuration and every
ancestor, and give the process only the credentials and files it needs.

See the [threat model](docs/security/threat-model.md) for the full list of
threats, non-protections and guidance.
