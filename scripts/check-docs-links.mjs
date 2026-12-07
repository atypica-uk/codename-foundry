import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

const ROOTS = [
  "README.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "AGENTS.md",
  "docs/roadmap.md",
  "docs/isolated-executor-followups.md",
  "docs/guide",
  "docs/security",
];

const SKIP_PREFIXES = ["docs/api/", "docs/superpowers/"];

function collect(path, files = []) {
  let info;
  try {
    info = statSync(path);
  } catch {
    return files;
  }
  if (info.isDirectory()) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.isDirectory()) collect(join(path, entry.name), files);
      else if (entry.isFile() && entry.name.endsWith(".md")) files.push(join(path, entry.name));
    }
    return files;
  }
  if (path.endsWith(".md")) files.push(path);
  return files;
}

function stripCode(text) {
  return text
    .replace(/```[\s\S]*?```/g, "")
    .replace(/~~~[\s\S]*?~~~/g, "")
    .replace(/`[^`\n]*`/g, "");
}

function existsExact(target) {
  const absolute = resolve(target);
  const parsed = absolute.startsWith(sep) ? absolute.slice(1).split(sep) : [];
  let current = sep;
  for (const part of parsed) {
    if (part === "") continue;
    let entries;
    try {
      entries = readdirSync(current);
    } catch {
      return false;
    }
    if (!entries.includes(part)) return false;
    current = join(current, part);
  }
  try {
    return statSync(current).isFile() || statSync(current).isDirectory();
  } catch {
    return false;
  }
}

function checkFile(file, problems) {
  const text = stripCode(readFileSync(file, "utf8"));
  const directory = resolve(file, "..");
  const pattern = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g;
  for (const match of text.matchAll(pattern)) {
    const raw = match[1];
    if (raw === undefined) continue;
    let target = raw.trim().replace(/^<|>$/g, "");
    if (
      target === "" ||
      target.startsWith("#") ||
      target.startsWith("/") ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)
    ) {
      continue;
    }
    target = target.split("#")[0].split("?")[0];
    if (target === "") continue;
    let decoded;
    try {
      decoded = decodeURIComponent(target);
    } catch {
      decoded = target;
    }
    const absolute = resolve(directory, decoded);
    const candidates = [absolute];
    if (!decoded.endsWith("/") && !/\.[a-zA-Z0-9]+$/.test(decoded)) {
      candidates.push(`${absolute}.md`);
    }
    if (!candidates.some((candidate) => existsExact(candidate))) {
      problems.push(`${relative(root, file)}: ${raw}`);
    }
  }
}

const files = [];
for (const entry of ROOTS) collect(resolve(root, entry), files);
const problems = [];
for (const file of new Set(files)) {
  const relativePath = relative(root, file).split(sep).join("/");
  if (SKIP_PREFIXES.some((prefix) => relativePath.startsWith(prefix))) continue;
  checkFile(file, problems);
}

if (problems.length > 0) {
  console.error("Broken documentation links:");
  for (const problem of problems.sort()) console.error(`  ${problem}`);
  process.exit(1);
}

console.log(`docs links ok (${new Set(files).size} files)`);
