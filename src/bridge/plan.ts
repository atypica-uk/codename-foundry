import type { FoundryConfig } from "../config/config";
import type { AgentDescriptor } from "../descriptors/agent";
import type { ModelPolicy } from "../descriptors/model";
import type { ToolDescriptor } from "../descriptors/tool";
import { FoundryError } from "../runtime/errors";

export interface BridgePlan {
  agents: AgentDescriptor[];
  tools: ToolDescriptor[];
  policy: ModelPolicy;
}

export function buildBridgePlan(
  config: FoundryConfig,
  agents: AgentDescriptor[],
): BridgePlan {
  return {
    agents,
    tools: config.tools ?? [],
    policy: config.modelPolicy,
  };
}

export function validateToolReferences(plan: BridgePlan): void {
  const customNames = new Set(plan.tools.map((tool) => tool.name));
  for (const agent of plan.agents) {
    for (const ref of agent.tools ?? []) {
      if (!ref.startsWith("custom:")) continue;
      const name = ref.slice("custom:".length);
      if (!customNames.has(name)) {
        throw new FoundryError({
          code: "UNKNOWN_TOOL",
          message: `Agent "${agent.id}" references unknown custom tool "${name}"`,
        });
      }
    }
  }
}
