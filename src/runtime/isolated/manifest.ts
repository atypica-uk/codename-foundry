import type { AgentDescriptor } from "../../descriptors/agent";
import { resolveModel, type ConcreteModel, type ModelPolicy } from "../../descriptors/model";
import {
  normalizePermissionRules,
  permissionAction,
  type PermissionRule,
} from "../../descriptors/permission";
import { FoundryError } from "../errors";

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

/** The file, search and shell tools isolated phase 1 permits. */
export const PHASE1_SAFE_TOOLS: readonly string[] = [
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

const DENY_ALL: PermissionRule = { action: "*", resource: "*", effect: "deny" };

function isDenyAll(rule: PermissionRule | undefined): boolean {
  return rule?.action === "*" && rule.resource === "*" && rule.effect === "deny";
}

function normalizePermissions(
  agent: AgentDescriptor,
  allow: readonly string[],
): PermissionRule[] {
  if (agent.permissions && agent.permissions.length > 0) {
    const rules = normalizePermissionRules(agent.permissions).map((rule) => ({
      ...rule,
      effect: rule.effect === "ask" ? "deny" : rule.effect,
    }));
    return isDenyAll(rules[0]) ? rules : [DENY_ALL, ...rules];
  }

  if (allow.length > 0) {
    const actions: string[] = [];
    for (const tool of allow) {
      const action = permissionAction(tool);
      if (!actions.includes(action)) actions.push(action);
    }
    return [
      DENY_ALL,
      ...actions.map((action) => ({
        action,
        resource: "*",
        effect: "allow" as const,
      })),
    ];
  }

  return [DENY_ALL];
}

function allowlist(agent: AgentDescriptor): AgentToolAllowlist {
  const denied = new Set(PHASE1_DENIED_TOOLS);
  const safe = new Set(PHASE1_SAFE_TOOLS);
  const requested = agent.tools ?? [];
  if (requested.includes("*")) {
    throw new FoundryError({
      code: "INVALID_DESCRIPTOR",
      message: `Agent "${agent.id}" requests a wildcard tool allowlist, which is denied`,
    });
  }

  const allow: string[] = [];
  const deniedRequests: string[] = [];
  for (const tool of requested) {
    if (denied.has(tool) || tool.startsWith("mcp__") || !safe.has(tool)) {
      deniedRequests.push(tool);
      continue;
    }
    allow.push(tool);
  }

  return {
    allow,
    deny: [...new Set([...PHASE1_DENIED_TOOLS, ...deniedRequests])],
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
    const tools = allowlist(agent);
    entries[agent.id] = {
      id: agent.id,
      system: agent.system,
      description: agent.description,
      mode: agent.mode ?? "primary",
      model: resolveModel(agent.model, policy),
      tools,
      permissions: normalizePermissions(agent, tools.allow),
    };
  }

  return {
    agents: entries,
    models,
    deniedTools: [...PHASE1_DENIED_TOOLS],
  };
}
