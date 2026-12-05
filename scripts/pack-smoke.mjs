import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const consumer = mkdtempSync(join(tmpdir(), "foundry-pack-smoke-"));
const packDir = join(consumer, "pack");

const REQUIRED_FILES = [
  "package.json",
  "README.md",
  "LICENSE",
  "CHANGELOG.md",
  "dist/index.js",
  "dist/index.d.ts",
];
const FORBIDDEN_PREFIXES = ["src/", "test/", "scripts/", "examples/", "isolated/", "docs/"];

const CONSUMER_SOURCE = `import {
  VERSION,
  createFoundry,
  defineAgent,
  defineModelPolicy,
  defineWorkflow,
  runWorkflow,
  type FoundryEvent,
  type ModelRef,
  type WorkflowDescriptor,
} from "@foundry/core";

const model: ModelRef = { providerID: "openai", modelID: "gpt-4o-mini" };
const policy = defineModelPolicy({
  tiers: { fast: model, balanced: model, powerful: model },
  defaultTier: "balanced",
});
const agent = defineAgent({ id: "smoke", description: "smoke", system: "smoke" });
const workflow: WorkflowDescriptor = defineWorkflow({
  id: "smoke",
  steps: [{ id: "run", agent: "smoke", produces: { name: "out" }, prompt: () => "x" }],
});
const event: FoundryEvent = { type: "text.delta", text: VERSION };
void event;
void policy;
void agent;
void workflow;
void createFoundry;
void runWorkflow;
`;

function run(command, args, cwd = consumer) {
  execFileSync(command, args, { cwd, stdio: "inherit", env: process.env });
}

function tscPath() {
  try {
    return fileURLToPath(import.meta.resolve("typescript/lib/tsc.js"));
  } catch {
    return join(root, "node_modules/typescript/lib/tsc.js");
  }
}

function writeConsumer(directory, dependencies) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify(
      {
        name: "foundry-pack-smoke",
        private: true,
        type: "module",
        dependencies,
        devDependencies: {
          "@types/node": pkg.devDependencies["@types/node"],
        },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(directory, "index.ts"), CONSUMER_SOURCE);
  writeFileSync(
    join(directory, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          types: ["node"],
        },
        include: ["index.ts"],
      },
      null,
      2,
    )}\n`,
  );
}

function typecheck(directory) {
  run(process.execPath, [tscPath(), "-p", join(directory, "tsconfig.json")], root);
}

function importRuntime(directory) {
  run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const [m, p] = await Promise.all([
  import("@foundry/core"),
  import("@foundry/core/package.json", { with: { type: "json" } }),
]);
if (m.VERSION !== p.default.version) {
  throw new Error(\`VERSION \${m.VERSION} does not match package version \${p.default.version}\`);
}`,
    ],
    directory,
  );
}

try {
  mkdirSync(packDir);
  run("npm", ["run", "prepack"], root);
  const packed = JSON.parse(
    execFileSync(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--pack-destination", packDir],
      { cwd: root, encoding: "utf8" },
    ),
  );
  const tarball = packed[0]?.filename;
  if (tarball === undefined) throw new Error("npm pack produced no tarball");

  const shipped = new Set(packed[0].files.map((entry) => entry.path));
  for (const required of REQUIRED_FILES) {
    if (!shipped.has(required)) throw new Error(`tarball is missing ${required}`);
  }
  for (const path of shipped) {
    if (FORBIDDEN_PREFIXES.some((prefix) => path.startsWith(prefix))) {
      throw new Error(`tarball unexpectedly ships ${path}`);
    }
  }

  const tarballPath = join(packDir, tarball);
  const peers = {};
  for (const [name, range] of Object.entries(pkg.peerDependencies ?? {})) {
    peers[name] = range;
  }

  const soloDir = join(consumer, "solo");
  writeConsumer(soloDir, { "@foundry/core": `file:${tarballPath}` });
  run("npm", ["install", "--omit=peer", "--no-audit", "--no-fund"], soloDir);
  typecheck(soloDir);
  importRuntime(soloDir);

  const peerDir = join(consumer, "peers");
  writeConsumer(peerDir, { "@foundry/core": `file:${tarballPath}`, ...peers });
  run("npm", ["install", "--no-audit", "--no-fund"], peerDir);
  typecheck(peerDir);
  importRuntime(peerDir);

  console.log("pack smoke passed");
} finally {
  rmSync(consumer, { recursive: true, force: true });
}
