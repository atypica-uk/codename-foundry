import { z } from "zod";
import { FoundryError, fromZodError } from "../runtime/errors";
import {
  PLUGIN_API_VERSION,
  type EventSink,
  type FoundryPlugin,
} from "./contract";

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const ID_MESSAGE = "must match ^[a-z0-9][a-z0-9._-]*$";
const SCOPES = ["run", "workflow", "executor"] as const;

const eventSinkSchema = z.strictObject({
  id: z.string().regex(ID_PATTERN, ID_MESSAGE),
  scopes: z.array(z.enum(SCOPES)).optional(),
  types: z.array(z.string().min(1, "types entries must be non-empty strings")).optional(),
  onEvent: z.custom<EventSink["onEvent"]>((value) => typeof value === "function", {
    message: "onEvent must be a function",
  }),
  onError: z
    .custom<NonNullable<EventSink["onError"]>>((value) => typeof value === "function", {
      message: "onError must be a function",
    })
    .optional(),
  close: z
    .custom<NonNullable<EventSink["close"]>>((value) => typeof value === "function", {
      message: "close must be a function",
    })
    .optional(),
});

const pluginSchema = z.strictObject({
  id: z.string().regex(ID_PATTERN, ID_MESSAGE),
  apiVersion: z.literal(PLUGIN_API_VERSION),
  providerRoutes: z.array(z.unknown()).optional(),
  brokeredTools: z.array(z.unknown()).optional(),
  sinks: z.array(eventSinkSchema).optional(),
});

function invalid(message: string): never {
  throw new FoundryError({ code: "INVALID_DESCRIPTOR", message });
}

function zodFailure(error: z.ZodError): never {
  const first = error.issues[0];
  const path = first?.path.join(".") ?? "";
  const message =
    path === ""
      ? `Invalid plugin: ${first?.message ?? "invalid plugin"}`
      : `Invalid plugin field "${path}": ${first?.message ?? "invalid value"}`;
  throw fromZodError(error, "INVALID_DESCRIPTOR", message);
}

/**
 * Validates and returns a plugin unchanged.
 *
 * Throws `FoundryError("INVALID_DESCRIPTOR")` for an unknown API version, a
 * malformed id, unknown keys, a plugin with no section, an empty section, a
 * duplicate sink id or a malformed sink. Provider-route and brokered-tool
 * entries are validated by the plugin section work that implements them.
 */
export function definePlugin(plugin: FoundryPlugin): FoundryPlugin {
  const result = pluginSchema.safeParse(plugin);
  if (!result.success) zodFailure(result.error);

  const sections = [
    ["providerRoutes", plugin.providerRoutes],
    ["brokeredTools", plugin.brokeredTools],
    ["sinks", plugin.sinks],
  ] as const;
  if (sections.every(([, section]) => section === undefined)) {
    invalid(
      'Plugin must declare at least one section ("providerRoutes", "brokeredTools" or "sinks")',
    );
  }
  for (const [name, section] of sections) {
    if (section !== undefined && section.length === 0) {
      invalid(`Plugin "${plugin.id}" declares an empty "${name}" section`);
    }
  }

  const sinkIDs = new Set<string>();
  for (const sink of plugin.sinks ?? []) {
    if (sinkIDs.has(sink.id)) {
      invalid(`Plugin "${plugin.id}" has duplicate sink id "${sink.id}"`);
    }
    sinkIDs.add(sink.id);
  }

  return plugin;
}
