import { parse as parseYaml } from "yaml";

export interface ParsedMarkdown {
  data: Record<string, unknown>;
  content: string;
}

export function parseFrontmatter(raw: string): ParsedMarkdown {
  const normalized = raw.replace(/^\uFEFF/, "");
  if (!normalized.startsWith("---")) {
    return { data: {}, content: normalized };
  }
  const end = normalized.indexOf("\n---", 3);
  if (end === -1) {
    return { data: {}, content: normalized };
  }
  const frontmatter = normalized.slice(normalized.indexOf("\n") + 1, end);
  const content = normalized.slice(end + 4).replace(/^\s*\n/, "");
  const parsed = parseYaml(frontmatter);
  const data = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  return { data, content };
}
