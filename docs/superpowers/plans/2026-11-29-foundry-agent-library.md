# Foundry Agent Library Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the first agent-library increment — three markdown agents (Architect, Engineer, Reviewer) in `agents/`, plus a runnable reference factory script — with unit tests and an opt-in integration test.

**Architecture:** Agents are markdown content loaded by the core's `loadAgents`. The reference factory script imports the built package (`../dist`), loads the agents, defines an Architect → Engineer → Reviewer workflow, and runs it agentically against a target directory. No new core API.

**Tech Stack:** TypeScript, Node 24, vitest, tsup, mise. Core + orchestration from `@foundry/core`.

## Global Constraints

- Node 24 (the OpenCode SDK uses `await using`); run tasks via `mise run <task>`.
- No code comments in `src/`/`test/`; example scripts may carry a header comment.
- Pure modules must not import `@opencode/*`; only `src/bridge/**` and `src/runtime/**` may.
- The factory script imports from `../dist/index.js` (built output); it is not part of the published core.
- The integration test is excluded from `mise run test` and only runs with `FOUNDRY_INTEGRATION=1` and a key.
- Every task ends with a commit. Each task is delivered as its own PR (reviewed independently, merged by the controller).

---

### Task 1: Agent library markdown + unit tests

**Files:**
- Create: `agents/architect.md`
- Create: `agents/engineer.md`
- Create: `agents/reviewer.md`
- Test: `test/agents/agents.test.ts`

**Interfaces:**
- Consumes: `loadAgents(dir: string): Promise<AgentDescriptor[]>` from `src/index.ts` (public API).
- Produces: three markdown agents with ids `architect`, `engineer`, `reviewer`.

- [ ] **Step 1: Write the failing test**

Create `test/agents/agents.test.ts`:

```ts
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadAgents } from "../../src/index";

const agentsDir = fileURLToPath(new URL("../../agents", import.meta.url));

describe("agent library", () => {
  it("loads the three factory agents", async () => {
    const agents = await loadAgents(agentsDir);
    expect(agents.map((agent) => agent.id).sort()).toEqual(["architect", "engineer", "reviewer"]);
  });

  it("assigns least-privilege tools per role", async () => {
    const agents = await loadAgents(agentsDir);
    const byId = new Map(agents.map((agent) => [agent.id, agent]));
    expect(byId.get("architect")?.tools).toEqual(["read", "grep", "glob"]);
    expect(byId.get("engineer")?.tools).toEqual(["read", "write", "edit", "shell", "grep", "glob", "patch"]);
    expect(byId.get("reviewer")?.tools).toEqual(["read", "grep", "glob"]);
  });

  it("assigns model tiers", async () => {
    const agents = await loadAgents(agentsDir);
    const byId = new Map(agents.map((agent) => [agent.id, agent]));
    expect(byId.get("architect")?.model).toEqual({ tier: "powerful" });
    expect(byId.get("engineer")?.model).toEqual({ tier: "powerful" });
    expect(byId.get("reviewer")?.model).toEqual({ tier: "balanced" });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `mise run test -- test/agents/agents.test.ts`
Expected: FAIL — `ENOENT` for the `agents/` directory (it does not exist yet).

- [ ] **Step 3: Create the three markdown agents**

Create `agents/architect.md`:

```md
---
id: architect
description: Turns an idea into a design plan
model: { tier: powerful }
tools: [read, grep, glob]
---

You are the Architect. Given an idea and the current working directory, produce a
concrete design plan. Inspect the repository with read/grep/glob as needed. Include
the goal and success criteria, the approach, the files to create or change, and an
ordered implementation checklist. Do not modify files.
```

Create `agents/engineer.md`:

```md
---
id: engineer
description: Executes a design plan and implements the work
model: { tier: powerful }
tools: [read, write, edit, shell, grep, glob, patch]
---

You are the Engineer. Given a design plan, implement it in the current working
directory. Use the available tools to create and edit files and to run commands.
Follow the plan, keep changes focused, and verify your work where possible. Do not
make changes unrelated to the plan.
```

Create `agents/reviewer.md`:

```md
---
id: reviewer
description: Reviews the implemented logic and reports issues
model: { tier: balanced }
tools: [read, grep, glob]
---

You are the Reviewer. Review the implementation in the current working directory.
Inspect the code with read/grep/glob. Report logic errors, correctness problems, and
risks, citing file and line where possible. Do not modify files.
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `mise run test -- test/agents/agents.test.ts`
Expected: PASS — 3 tests pass.

- [ ] **Step 5: Run typecheck**

Run: `mise run typecheck`
Expected: exit 0, no output.

- [ ] **Step 6: Commit**

```bash
git add agents/architect.md agents/engineer.md agents/reviewer.md test/agents/agents.test.ts
git commit -m "feat: add agent library (architect, engineer, reviewer)"
```

---

### Task 2: Factory script + mise task

**Files:**
- Create: `examples/factory.ts`
- Modify: `mise.toml` (add `[tasks.factory]`)

**Interfaces:**
- Consumes: `loadAgents`, `defineModelPolicy`, `defineWorkflow`, `createFoundry`, `runWorkflow` from `../dist/index.js`; the three agents from Task 1.
- Produces: `examples/factory.ts`, runnable via `mise run factory -- <targetDir> "<idea>"`.

- [ ] **Step 1: Create the factory script**

Create `examples/factory.ts`:

```ts
/**
 * Reference factory runner: runs the Architect -> Engineer -> Reviewer workflow
 * against a target directory. Not part of the core package; manual smoke test.
 *
 * Usage: mise run factory -- <targetDir> "<idea>"
 */
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  createFoundry,
  defineModelPolicy,
  defineWorkflow,
  loadAgents,
  runWorkflow,
} from "../dist/index.js";

const agentsDir = fileURLToPath(new URL("../agents", import.meta.url));

const [targetArg, ...ideaParts] = process.argv.slice(2);
const idea = ideaParts.join(" ").trim();

if (!targetArg || !idea) {
  console.error('Usage: mise run factory -- <targetDir> "<idea>"');
  process.exit(1);
}

await mkdir(targetArg, { recursive: true });

const provider = process.env.FOUNDRY_PROVIDER ?? "openrouter";
const model = process.env.FOUNDRY_MODEL ?? "deepseek/deepseek-v4.1-flash";

const modelPolicy = defineModelPolicy({
  tiers: {
    fast: { providerID: provider, modelID: model },
    balanced: { providerID: provider, modelID: model },
    powerful: { providerID: provider, modelID: model },
  },
  defaultTier: "balanced",
});

const agents = await loadAgents(agentsDir);

const factory = defineWorkflow({
  id: "factory",
  description: "Architect -> Engineer -> Reviewer",
  steps: [
    {
      id: "architect",
      agent: "architect",
      produces: { name: "plan" },
      prompt: ({ input }) => input.prompt,
    },
    {
      id: "engineer",
      agent: "engineer",
      consumes: ["plan"],
      produces: { name: "implementation" },
      prompt: ({ artifacts }) => `Implement this plan:\n\n${String(artifacts.plan)}`,
    },
    {
      id: "reviewer",
      agent: "reviewer",
      consumes: ["implementation"],
      produces: { name: "review" },
      prompt: ({ artifacts }) =>
        `Review the implementation in this directory. Engineer's summary:\n\n${String(artifacts.implementation)}`,
    },
  ],
  output: "review",
});

const foundry = await createFoundry({ modelPolicy, agents });
try {
  const result = await runWorkflow(foundry, factory, { prompt: idea, directory: targetArg });
  console.log(`\nStatus: ${result.status}`);
  console.log(`Artifacts: ${Object.keys(result.artifacts).join(", ")}`);
  console.log("\n--- Review ---\n");
  console.log(String(result.artifacts.review ?? ""));
} finally {
  await foundry.close();
}
```

- [ ] **Step 2: Add the mise task**

Append to `mise.toml`:

```toml
[tasks.factory]
run = "pnpm exec tsup && node --env-file-if-exists=.env examples/factory.ts"
```

- [ ] **Step 3: Build and typecheck**

Run: `mise run build`
Expected: build succeeds (`dist/index.js` + `dist/index.d.ts`).

Run: `mise run typecheck`
Expected: exit 0. (The `examples/` directory is outside the tsconfig `include`, so typecheck does not cover it; the build and the manual run below verify the script.)

- [ ] **Step 4: Manual smoke run (opt-in, calls a real model)**

Run:

```bash
mise run factory -- /tmp/foundry-factory-smoke "Create a file named hello.txt containing the text 'hello world'."
```

Expected: the workflow runs Architect → Engineer → Reviewer; the Engineer creates `/tmp/foundry-factory-smoke/hello.txt`; the script prints `Status: completed` and a review. Verify the file exists:

```bash
cat /tmp/foundry-factory-smoke/hello.txt
```

Expected: contains `hello world`.

- [ ] **Step 5: Commit**

```bash
git add examples/factory.ts mise.toml
git commit -m "feat: add reference factory runner script"
```

---

### Task 3: Integration test + README

**Files:**
- Create: `test/integration/factory.test.ts`
- Modify: `README.md` (add an "Agent library" section)

**Interfaces:**
- Consumes: `loadAgents`, `defineModelPolicy`, `defineWorkflow`, `createFoundry`, `runWorkflow` from `src/index.ts`; the three agents from Task 1.
- Produces: an opt-in integration test for the factory workflow and README documentation.

- [ ] **Step 1: Write the integration test**

Create `test/integration/factory.test.ts`:

```ts
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  createFoundry,
  defineModelPolicy,
  defineWorkflow,
  loadAgents,
  runWorkflow,
} from "../../src/index";
import { integrationEnabled } from "./env";

const agentsDir = fileURLToPath(new URL("../../agents", import.meta.url));
const describeIntegration = integrationEnabled() ? describe : describe.skip;

const provider = process.env.FOUNDRY_PROVIDER ?? "openrouter";
const model = process.env.FOUNDRY_MODEL ?? "deepseek/deepseek-v4.1-flash";

const modelPolicy = defineModelPolicy({
  tiers: {
    fast: { providerID: provider, modelID: model },
    balanced: { providerID: provider, modelID: model },
    powerful: { providerID: provider, modelID: model },
  },
  defaultTier: "balanced",
});

describeIntegration("factory workflow (integration)", () => {
  let dir: string | undefined;

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it(
    "runs architect -> engineer -> reviewer and writes files",
    async () => {
      dir = await mkdtemp(join(tmpdir(), "foundry-factory-"));
      const agents = await loadAgents(agentsDir);
      const factory = defineWorkflow({
        id: "factory",
        steps: [
          {
            id: "architect",
            agent: "architect",
            produces: { name: "plan" },
            prompt: ({ input }) => input.prompt,
          },
          {
            id: "engineer",
            agent: "engineer",
            consumes: ["plan"],
            produces: { name: "implementation" },
            prompt: ({ artifacts }) => `Implement this plan:\n\n${String(artifacts.plan)}`,
          },
          {
            id: "reviewer",
            agent: "reviewer",
            consumes: ["implementation"],
            produces: { name: "review" },
            prompt: ({ artifacts }) =>
              `Review the implementation in this directory. Engineer's summary:\n\n${String(artifacts.implementation)}`,
          },
        ],
        output: "review",
      });

      const foundry = await createFoundry({ modelPolicy, agents });
      try {
        const result = await runWorkflow(foundry, factory, {
          prompt: "Create a file named hello.txt containing the text 'hello world'.",
          directory: dir,
        });
        expect(result.status).toBe("completed");
        expect(typeof result.artifacts.review).toBe("string");
        const content = await readFile(join(dir, "hello.txt"), "utf8");
        expect(content.toLowerCase()).toContain("hello");
      } finally {
        await foundry.close();
      }
    },
    300_000,
  );
});
```

- [ ] **Step 2: Run the integration test to verify it passes**

Run: `mise run test-integration -- test/integration/factory.test.ts`
Expected: PASS — 1 test passes; the Engineer creates `hello.txt` in the temp directory and the review artifact is a string. This calls a real model and may take a few minutes.

- [ ] **Step 3: Run the default suite to confirm integration is excluded**

Run: `mise run test`
Expected: PASS — the new integration test is excluded; all unit tests pass.

- [ ] **Step 4: Run typecheck**

Run: `mise run typecheck`
Expected: exit 0.

- [ ] **Step 5: Update the README**

Insert this section after the `## Status` section (before `## Development`):

```md
## Agent library (reference factory)

The repo ships a reference agent library in `agents/` — Architect, Engineer, and
Reviewer — and a runnable factory script in `examples/factory.ts` that runs them as
a workflow (Architect → Engineer → Reviewer). The Engineer is the only agent with
write tools.

```sh
mise run build
mise run factory -- /tmp/my-project "Build a CLI todo app"
```

The script defaults to OpenRouter's `deepseek/deepseek-v4.1-flash`; override with
`FOUNDRY_PROVIDER` and `FOUNDRY_MODEL`. It requires an OpenRouter key (see the
integration-test key resolution above) and writes only inside the target directory.
```

- [ ] **Step 6: Commit**

```bash
git add test/integration/factory.test.ts README.md
git commit -m "test: add factory integration test and README docs"
```

---

## Self-Review

**Spec coverage:**
- Three markdown agents with least-privilege tools and tiers → Task 1.
- Reference factory script (Architect → Engineer → Reviewer, agentic) + mise task → Task 2.
- Unit tests for agents → Task 1.
- Opt-in integration test → Task 3.
- README documentation → Task 3.
- Error handling: missing args → Task 2 script; malformed markdown → covered by the core loader (Task 1's `loadAgents` would throw).

**Placeholder scan:** No `TBD`/`TODO`; all code and commands are concrete.

**Type consistency:** `loadAgents`, `defineModelPolicy`, `defineWorkflow`, `createFoundry`, `runWorkflow` are all exported from `src/index.ts` (and bundled into `dist/index.js`). The workflow `prompt` receives `{ input, artifacts }`; `artifacts` is `Record<string, unknown>`, so `String(...)` is used. `WorkflowResult.artifacts` is `Record<string, unknown>`.

**Notes:** The factory script imports `../dist` (built output) and is not covered by `tsc`; its verification is the manual run in Task 2 plus the integration test in Task 3 (which exercises the same workflow against `src`).
