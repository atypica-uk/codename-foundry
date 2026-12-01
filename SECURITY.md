# Security Policy

Foundry runs AI agents that can read and modify files and call tools on the
machine it runs on. It is a framework, **not a sandbox**. Before running it
against a repository you do not control, read the
[threat model](docs/security/threat-model.md).

## Supported versions

Foundry is pre-1.0. Only the latest `main` is supported; security fixes land
there. There are no backports or long-term support branches.

## Reporting a vulnerability

Use GitHub's **private security advisory** flow:

<https://github.com/atypica-uk/codename-foundry/security/advisories/new>

Do not open a public issue for a suspected vulnerability. If private reporting
is not enabled on the repository, contact a maintainer to enable it rather than
posting details publicly.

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
- Default behaviours that are unsafe in a way the documentation does not
  disclose (for example, an implicit permission default).
- Documentation that materially misleads users about a security boundary.

## Out of scope

- Vulnerabilities in OpenCode, model providers, models or third-party plugins;
  report those upstream.
- Malicious or incorrect content produced by a model (prompt injection payloads
  themselves are not a vulnerability in Foundry).
- Misconfiguration, such as deliberately allowing all permissions, running with
  credentials in the environment, or pointing agents at an untrusted directory
  without accepting the risks in the threat model.
- The correctness or safety of agent output, including code the agents write.

## Current posture

The embedded runtime executes in the caller's process with the caller's
filesystem, environment and credentials. Agents that omit `permissions` default
to allow-all so headless runs do not block on prompts. There is no sandbox,
filesystem jail, network isolation or credential broker; the planned isolated
executor (roadmap H7) is not implemented.

If you need isolation today, run Foundry inside a disposable environment you
control and give the process only the credentials and files it needs.
