import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function fromDotEnv(): string | undefined {
  try {
    const raw = readFileSync(join(process.cwd(), ".env"), "utf8");
    for (const line of raw.split("\n")) {
      const match = /^\s*OPENROUTER_API_KEY\s*=\s*(.*)\s*$/.exec(line);
      if (!match) continue;
      const value = match[1].replace(/^["']|["']$/g, "").trim();
      if (value.length > 0) return value;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function fromOpenCodeAuth(): string | undefined {
  try {
    const raw = readFileSync(join(homedir(), ".local", "share", "opencode", "auth.json"), "utf8");
    const parsed = JSON.parse(raw) as { openrouter?: { key?: string } };
    return parsed.openrouter?.key;
  } catch {
    return undefined;
  }
}

export function resolveOpenRouterKey(): string | undefined {
  return process.env.OPENROUTER_API_KEY ?? fromDotEnv() ?? fromOpenCodeAuth();
}

export function integrationEnabled(): boolean {
  const key = resolveOpenRouterKey();
  if (key) process.env.OPENROUTER_API_KEY = key;
  return process.env.FOUNDRY_INTEGRATION === "1" && Boolean(key);
}
