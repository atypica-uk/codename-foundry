import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const fixture = join(root, "scripts/pack-smoke/fixture");
const pluginFixture = join(root, "scripts/pack-smoke/plugin");

function sorted(record) {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

const fixturePkg = {
  name: "foundry-pack-smoke-peer",
  private: true,
  type: "module",
  dependencies: sorted({ ...pkg.dependencies, ...pkg.peerDependencies }),
  devDependencies: {
    "@types/node": pkg.devDependencies["@types/node"],
  },
};

writeFileSync(
  join(fixture, "package.json"),
  `${JSON.stringify(fixturePkg, null, 2)}\n`,
);

const pluginPkg = JSON.parse(
  readFileSync(join(pluginFixture, "package.json"), "utf8"),
);
pluginPkg.devDependencies = {
  ...pluginPkg.devDependencies,
  "@types/node": pkg.devDependencies["@types/node"],
};
writeFileSync(
  join(pluginFixture, "package.json"),
  `${JSON.stringify(pluginPkg, null, 2)}\n`,
);
execFileSync(
  "npm",
  ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
  { cwd: fixture, stdio: "inherit" },
);
