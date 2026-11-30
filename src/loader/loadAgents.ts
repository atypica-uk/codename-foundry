import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { defineAgent, type AgentDescriptor } from "../descriptors/agent";
import { FoundryError, isFoundryError } from "../runtime/errors";
import { parseFrontmatter } from "./frontmatter";

export function parseAgentFile(raw: string, source?: string): AgentDescriptor {
  const { data, content } = parseFrontmatter(raw);
  try {
    return defineAgent({ ...data, system: content.trim() });
  } catch (error) {
    const label = source ? ` (${source})` : "";
    if (isFoundryError(error)) {
      throw new FoundryError({
        code: error.code,
        message: `Failed to parse agent${label}: ${error.message}`,
        details: error.details,
        cause: error,
      });
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse agent${label}: ${message}`);
  }
}

/** Loads `*.md` agent files from a directory into validated `AgentDescriptor`s (sorted by id). */
export async function loadAgents(dir: string): Promise<AgentDescriptor[]> {
  const entries = await readdir(dir);
  const files = entries.filter((name) => name.endsWith(".md")).sort();
  const agents: AgentDescriptor[] = [];
  for (const file of files) {
    const path = join(dir, file);
    const raw = await readFile(path, "utf8");
    agents.push(parseAgentFile(raw, path));
  }
  return agents.sort((a, b) => a.id.localeCompare(b.id));
}
