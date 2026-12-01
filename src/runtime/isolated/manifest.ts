import type { AgentDescriptor } from "../../descriptors/agent";
import { resolveModel, type ConcreteModel, type ModelPolicy } from "../../descriptors/model";
import type { PermissionRule } from "../../descriptors/permission";

/** Tools that isolated phase 1 always denies, regardless of the agent descriptor. */
export const PHASE1_DENIED_TOOLS: readonly string[] = [
  "patch",
  "cd",
  "question",
  "form",
  "forms",
  "subagent",
  "task",
  "webfetch",
  "websearch",
  "browser",
  "mcp",
  "machine",
  "pty",
];

/** The file, search and shell tools available when an agent does not name its own allowlist. */
export const PHASE1_DEFAULT_TOOLS: readonly string[] = [
  "read",
  "write",
  "edit",
  "glob",
  "grep",
  "shell",
];

/** An agent's effective tool allowlist and the phase-1 denials that override it. */
export interface AgentToolAllowlist {
  allow: string[];
  deny: string[];
}

/** Everything the guard and the generated OpenCode config need for one agent. */
export interface AgentManifestEntry {
  id: string;
  system: string;
  description: string;
  mode: "primary" | "subagent";
  model: ConcreteModel;
  tools: AgentToolAllowlist;
  permissions: PermissionRule[];
}

/** The isolated runtime's per-agent policy and provider model catalog. */
export interface AgentManifest {
  agents: Record<string, AgentManifestEntry>;
  models: Record<string, string[]>;
  deniedTools: string[];
}

function modelCandidates(policy: ModelPolicy, agents: readonly AgentDescriptor[]): ConcreteModel[] {
  const candidates: ConcreteModel[] = [];
  for (const tier of Object.values(policy.tiers)) {
    for (const model of Array.isArray(tier) ? tier : [tier]) candidates.push(model);
  }
  for (const agent of agents) {
    if (agent.model && "providerID" in agent.model) candidates.push(agent.model);
  }
  return candidates;
}

function normalizePermissions(agent: AgentDescriptor): PermissionRule[] {
  const rules =
    agent.permissions && agent.permissions.length > 0
      ? agent.permissions
      : [{ action: "*", resource: "*", effect: "allow" as const }];
  return rules.map((rule) => ({
    action: rule.action,
    resource: rule.resource,
    effect: rule.effect === "ask" ? "deny" : rule.effect,
  }));
}

function allowlist(agent: AgentDescriptor): AgentToolAllowlist {
  const denied = new Set(PHASE1_DENIED_TOOLS);
  const requested = agent.tools ?? PHASE1_DEFAULT_TOOLS;
  return {
    allow: requested.filter((tool) => !denied.has(tool)),
    deny: [...PHASE1_DENIED_TOOLS],
  };
}

/** Builds the guard manifest and model catalog for a set of agents and a model policy. */
export function buildManifest(
  policy: ModelPolicy,
  agents: readonly AgentDescriptor[],
): AgentManifest {
  const models: Record<string, string[]> = Object.create(null);
  for (const model of modelCandidates(policy, agents)) {
    const list = models[model.providerID] ?? [];
    if (!list.includes(model.modelID)) list.push(model.modelID);
    models[model.providerID] = list;
  }

  const entries: Record<string, AgentManifestEntry> = Object.create(null);
  for (const agent of agents) {
    entries[agent.id] = {
      id: agent.id,
      system: agent.system,
      description: agent.description,
      mode: agent.mode ?? "primary",
      model: resolveModel(agent.model, policy),
      tools: allowlist(agent),
      permissions: normalizePermissions(agent),
    };
  }

  return {
    agents: entries,
    models,
    deniedTools: [...PHASE1_DENIED_TOOLS],
  };
}
