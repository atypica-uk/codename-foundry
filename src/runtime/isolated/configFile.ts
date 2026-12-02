import type { ResolvedIsolatedConfig } from "./config";
import type { AgentManifest } from "./manifest";

const GUARD_PLUGIN_PATH = "/opt/foundry/plugins/guard";

/** The stable id the guard plugin exposes to readiness. */
export const GUARD_PLUGIN_ID = "foundry.guard";

/**
 * Generates the OpenCode configuration content mounted into the agent container.
 *
 * Providers point at the proxy and carry only the proxy token. Real provider
 * keys, the server password and per-agent tool lists never appear here.
 */
export function generateOpenCodeConfig(
  resolved: ResolvedIsolatedConfig,
  manifest: AgentManifest,
): string {
  const providers: Record<string, unknown> = Object.create(null);
  for (const providerID of Object.keys(resolved.routes)) {
    const models: Record<string, Record<string, never>> = Object.create(null);
    for (const modelID of manifest.models[providerID] ?? []) models[modelID] = {};
    providers[providerID] = {
      settings: {
        baseURL: `http://127.0.0.1:4097/${providerID}`,
        apiKey: resolved.proxyToken,
      },
      models,
    };
  }

  const agents: Record<string, unknown> = Object.create(null);
  for (const [id, entry] of Object.entries(manifest.agents)) {
    agents[id] = {
      system: entry.system,
      description: entry.description,
      mode: entry.mode,
      model: { providerID: entry.model.providerID, model: entry.model.modelID },
      permissions: entry.permissions,
    };
  }

  return JSON.stringify(
    {
      providers,
      agents,
      mcp: {},
      plugins: [GUARD_PLUGIN_PATH],
    },
    null,
    2,
  );
}
