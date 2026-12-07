import type {
  BrokeredTool,
  EventSink,
  FoundryPlugin,
  ProviderRoute,
} from "./contract";
import { definePlugin } from "./definePlugin";
import { FoundryError } from "../runtime/errors";
import type { Json } from "../types";

/** A plugin mode used by the contract's mode matrix. */
export type PluginMode = "embedded" | "client" | "isolated";

/** One sink and the plugin that declared it, in config order. */
export interface ResolvedSink {
  pluginID: string;
  sink: EventSink;
}

/** The validated plugin sections, before runtime-specific wiring. */
export interface ResolvedPlugins {
  plugins: FoundryPlugin[];
  providerRoutes: ProviderRoute[];
  brokeredTools: BrokeredTool[];
  brokeredToolNames: string[];
  sinks: ResolvedSink[];
}

const BUILTIN_TOOL_NAMES = new Set([
  "read",
  "write",
  "edit",
  "glob",
  "grep",
  "shell",
  "patch",
  "cd",
  "webfetch",
  "websearch",
  "browser",
  "mcp",
  "task",
  "subagent",
  "question",
  "form",
  "forms",
  "machine",
  "pty",
]);

function invalid(message: string, details?: Json): never {
  throw new FoundryError({
    code: "INVALID_DESCRIPTOR",
    message,
    ...(details === undefined ? {} : { details }),
  });
}

function sectionUnsupported(
  pluginID: string,
  section: "providerRoutes" | "brokeredTools",
  mode: PluginMode,
): never {
  const details = { plugin: pluginID, section, mode };
  if (mode !== "isolated") {
    invalid(
      `Plugin "${pluginID}" declares ${section}, which is not supported in ${mode} mode; it is supported in isolated mode only`,
      details,
    );
  }
  invalid(
    `Plugin "${pluginID}" declares ${section}, which is not implemented yet; see ${
      section === "providerRoutes" ? "#127" : "#128"
    }`,
    details,
  );
}

/**
 * Validates and resolves the plugin list for one runtime mode.
 *
 * Duplicate plugin, sink, provider-route and brokered-tool IDs, and brokered
 * names that shadow a built-in or custom tool, are rejected before the mode
 * matrix. Sinks are returned in config order. Provider routes and brokered
 * tools are rejected outside isolated mode and are temporary rejections in
 * isolated mode until #127/#128 implement them.
 */
export function resolvePlugins(
  plugins: readonly FoundryPlugin[] | undefined,
  options: { mode: PluginMode; customToolNames?: readonly string[] },
): ResolvedPlugins {
  const checked = (plugins ?? []).map((plugin) => definePlugin(plugin));
  const pluginIDs = new Set<string>();
  const sinkIDs = new Set<string>();
  const routeIDs = new Set<string>();
  const toolNames = new Set<string>();
  const customToolNames = new Set(options.customToolNames ?? []);
  const sinks: ResolvedSink[] = [];
  const providerRoutes: ProviderRoute[] = [];
  const brokeredTools: BrokeredTool[] = [];

  for (const plugin of checked) {
    if (pluginIDs.has(plugin.id)) {
      invalid(`Duplicate plugin id "${plugin.id}"`);
    }
    pluginIDs.add(plugin.id);

    for (const sink of plugin.sinks ?? []) {
      if (sinkIDs.has(sink.id)) {
        invalid(`Duplicate sink id "${sink.id}"`);
      }
      sinkIDs.add(sink.id);
      sinks.push({ pluginID: plugin.id, sink });
    }

    for (const route of plugin.providerRoutes ?? []) {
      if (routeIDs.has(route.providerID)) {
        invalid(`Duplicate provider route id "${route.providerID}"`);
      }
      routeIDs.add(route.providerID);
      providerRoutes.push(route);
    }

    for (const tool of plugin.brokeredTools ?? []) {
      if (toolNames.has(tool.name)) {
        invalid(`Duplicate brokered tool name "${tool.name}"`);
      }
      if (BUILTIN_TOOL_NAMES.has(tool.name)) {
        invalid(`Brokered tool "${tool.name}" shadows a built-in tool`);
      }
      if (customToolNames.has(tool.name)) {
        invalid(`Brokered tool "${tool.name}" shadows a custom tool`);
      }
      toolNames.add(tool.name);
      brokeredTools.push(tool);
    }
  }

  for (const plugin of checked) {
    if ((plugin.providerRoutes?.length ?? 0) > 0 && options.mode !== "isolated") {
      invalid(
        `Plugin "${plugin.id}" declares providerRoutes, which is not supported in ${options.mode} mode; it is supported in isolated mode only`,
        { plugin: plugin.id, section: "providerRoutes", mode: options.mode },
      );
    }
    if ((plugin.brokeredTools?.length ?? 0) > 0) {
      sectionUnsupported(plugin.id, "brokeredTools", options.mode);
    }
  }

  return {
    plugins: checked,
    providerRoutes,
    brokeredTools,
    brokeredToolNames: brokeredTools.map((tool) => tool.name),
    sinks,
  };
}
