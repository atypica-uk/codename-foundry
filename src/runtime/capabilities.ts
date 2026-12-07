import path from "node:path";
import { z } from "zod";
import { FoundryError, fromZodError } from "./errors";

/**
 * A narrow-only set of capabilities for a run or workflow step.
 *
 * Every field restricts the agent manifest; nothing widens it. Omitted fields
 * are unconstrained by the capability (the manifest still applies), while an
 * empty `tools` or `paths` array denies all tools or file paths respectively.
 */
export interface CapabilitySet {
  /** The tools the session may use, intersected with the agent manifest allowlist. */
  tools?: readonly string[];
  /** Absolute host path roots the session may access with file tools; omitted means the run directory. */
  paths?: readonly string[];
  /** Set to `false` to remove the `shell` tool for the session. */
  allowShell?: boolean;
}

/** Tool names a capability set may reference; the manifest still filters unavailable ones. */
export const KNOWN_TOOLS: readonly string[] = Object.freeze([
  "read",
  "write",
  "edit",
  "glob",
  "grep",
  "shell",
  "patch",
  "cd",
]);

/** Options for {@link validateCapabilities}. */
export interface ValidateCapabilitiesOptions {
  /**
   * Additional tool names a capability set may reference, such as configured
   * brokered tools. The built-in `KNOWN_TOOLS` remain the default; this only
   * adds names, it never widens a manifest.
   */
  knownTools?: readonly string[];
}

const capabilityPathSchema = z
  .string()
  .min(1, "Capability paths must be non-empty")
  .superRefine((value, ctx) => {
    if (value.includes("\0")) {
      ctx.addIssue({ code: "custom", message: "Capability paths must not contain null bytes" });
      return;
    }
    if (!path.isAbsolute(value)) {
      ctx.addIssue({ code: "custom", message: `Capability path must be absolute: ${value}` });
      return;
    }
    if (value.split(/[\\/]+/).includes("..")) {
      ctx.addIssue({ code: "custom", message: `Capability path must not contain "..": ${value}` });
    }
  });

function capabilitySetSchema(knownTools: ReadonlySet<string>) {
  return z.strictObject({
    tools: z
      .array(
        z.string().min(1, "Capability tools must be non-empty").superRefine((tool, ctx) => {
          if (!knownTools.has(tool)) {
            ctx.addIssue({ code: "custom", message: `Unknown capability tool "${tool}"` });
          }
        }),
      )
      .optional(),
    paths: z.array(capabilityPathSchema).optional(),
    allowShell: z.boolean().optional(),
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Validates a capability set and returns the validated set.
 *
 * Throws `FoundryError("INVALID_DESCRIPTOR")` for unknown keys, unknown tool
 * names, non-string or empty entries, relative or traversal paths, null bytes,
 * and a non-boolean `allowShell`. `options.knownTools` adds configured tool
 * names (for example brokered tools) to the built-in allowlist.
 */
export function validateCapabilities(
  input: unknown,
  options: ValidateCapabilitiesOptions = {},
): CapabilitySet {
  if (!isPlainObject(input)) {
    throw invalid("Invalid capability set: expected an object");
  }
  const known = new Set(KNOWN_TOOLS);
  for (const tool of options.knownTools ?? []) known.add(tool);
  const result = capabilitySetSchema(known).safeParse(input);
  if (!result.success) {
    throw fromZodError(result.error, "INVALID_DESCRIPTOR", "Invalid capability set");
  }
  return result.data;
}

function invalid(message: string): FoundryError {
  return new FoundryError({ code: "INVALID_DESCRIPTOR", message });
}

function contains(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

function normalizeRoot(root: string): string {
  const resolved = path.resolve(root);
  return resolved.length > 1 && resolved.endsWith(path.sep)
    ? resolved.slice(0, -path.sep.length)
    : resolved;
}

function intersectTools(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): string[] | undefined {
  if (a === undefined) return b === undefined ? undefined : [...new Set(b)];
  if (b === undefined) return [...new Set(a)];
  const allowed = new Set(b);
  return [...new Set(a)].filter((tool) => allowed.has(tool));
}

function intersectPaths(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): string[] | undefined {
  if (a === undefined) return b === undefined ? undefined : [...b];
  if (b === undefined) return [...a];

  const roots: string[] = [];
  for (const left of a) {
    const normalizedLeft = normalizeRoot(left);
    for (const right of b) {
      const normalizedRight = normalizeRoot(right);
      if (contains(normalizedLeft, normalizedRight)) roots.push(normalizedRight);
      else if (contains(normalizedRight, normalizedLeft)) roots.push(normalizedLeft);
    }
  }

  const unique = [...new Set(roots)];
  return unique.filter(
    (root) => !unique.some((other) => other !== root && contains(other, root)),
  );
}

/**
 * Intersects two capability sets into the narrowest set both permit.
 *
 * Tools intersect by membership (an empty set stays empty), path roots use
 * containment (the nested root wins, disjoint sets become `[]`, and `undefined`
 * means unconstrained), and `allowShell: false` wins over `true` or an omitted
 * value. Returns `undefined` only when both sets are omitted.
 */
export function intersectCapabilities(
  a?: CapabilitySet,
  b?: CapabilitySet,
): CapabilitySet | undefined {
  if (a === undefined && b === undefined) return undefined;

  const result: CapabilitySet = {};
  const tools = intersectTools(a?.tools, b?.tools);
  if (tools !== undefined) result.tools = tools;
  const paths = intersectPaths(a?.paths, b?.paths);
  if (paths !== undefined) result.paths = paths;
  const allowShell =
    a?.allowShell === false || b?.allowShell === false
      ? false
      : (a?.allowShell ?? b?.allowShell);
  if (allowShell !== undefined) result.allowShell = allowShell;
  return result;
}
