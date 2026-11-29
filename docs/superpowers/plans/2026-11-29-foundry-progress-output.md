# Foundry Runner Progress Output Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the reference factory runner show progress (minimal by default, verbose with a flag) by streaming workflow events.

**Architecture:** Extract a pure renderer (`examples/render.ts`) mapping `WorkflowEvent` → output lines plus a small stateful glue; switch `examples/factory.ts` from `runWorkflow` to `streamWorkflow` and render. No core/public API change.

**Tech Stack:** TypeScript, Node 24 (type-stripped `.ts` execution), vitest, mise.

## Global Constraints

- Node 24; run tasks with `mise`. Tests: `mise run test -- <path>`. Typecheck: `mise run typecheck`.
- No code comments in `src/`/`test/`; example scripts may keep/extend a header comment.
- No new dependencies.
- The change is confined to `examples/` (+ one test under `test/`). No change to `src/` or the public API.
- The runner imports the built package (`../dist/index.js`) and the local renderer (`./render.ts`, explicit extension for Node type-stripping).
- Every task ends with a commit. Each task is delivered as its own PR (reviewed independently, merged by the controller).

---

### Task 1: Renderer module + tests

**Files:**
- Create: `examples/render.ts`
- Test: `test/render.test.ts`

**Interfaces:**
- Consumes: `WorkflowEvent` (`../src/orchestration/events`), `FoundryEvent` (`../src/runtime/events`), `WorkflowError` (for test fixtures).
- Produces: `describeEvent(event: WorkflowEvent, verbose: boolean): string | undefined`; `createRenderer(options: { verbose: boolean; write: (chunk: string) => void }): (event: WorkflowEvent) => void`.

- [ ] **Step 1: Write the failing test**

Create `test/render.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { describeEvent } from "../examples/render";
import type { WorkflowEvent } from "../src/orchestration/events";
import { WorkflowError } from "../src/orchestration/errors";

const wf = (event: WorkflowEvent, verbose = false) => describeEvent(event, verbose);

describe("describeEvent", () => {
  it("renders workflow start", () => {
    expect(wf({ type: "workflow.started", workflowID: "factory", runID: "r" })).toBe("▶ factory");
  });

  it("renders step start without loop context", () => {
    expect(wf({ type: "step.started", workflowID: "w", stepID: "architect", agentID: "architect" })).toBe(
      "→ architect (architect)",
    );
  });

  it("renders step start with 1-based loop context", () => {
    expect(
      wf({ type: "step.started", workflowID: "w", stepID: "review-code", agentID: "reviewer", loopID: "review", iteration: 1 }),
    ).toBe("→ review-code (reviewer) [review #2]");
  });

  it("renders step completed with artifact name", () => {
    expect(
      wf({ type: "step.completed", workflowID: "w", stepID: "architect", artifact: { name: "plan", value: "x" } }),
    ).toBe("✓ architect → plan");
  });

  it("renders step skipped", () => {
    expect(wf({ type: "step.skipped", workflowID: "w", stepID: "fix" })).toBe("· fix (skipped)");
  });

  it("renders the loop lifecycle", () => {
    expect(wf({ type: "loop.started", workflowID: "w", loopID: "review" })).toBe("↻ review");
    expect(wf({ type: "loop.iteration", workflowID: "w", loopID: "review", iteration: 0 })).toBe("  · iteration 1");
    expect(
      wf({ type: "loop.completed", workflowID: "w", loopID: "review", iterations: 2, converged: true }),
    ).toBe("✓ review — 2 iteration(s), converged");
    expect(
      wf({ type: "loop.completed", workflowID: "w", loopID: "review", iterations: 3, converged: false }),
    ).toBe("✓ review — 3 iteration(s), not converged");
  });

  it("renders step failure", () => {
    const event = {
      type: "step.failed",
      workflowID: "w",
      stepID: "s",
      error: new WorkflowError({ code: "RUN_FAILED", message: "boom" }),
    } as WorkflowEvent;
    expect(wf(event)).toBe("✗ s failed: boom");
  });

  it("renders workflow completed with artifact names", () => {
    expect(
      wf({
        type: "workflow.completed",
        workflowID: "w",
        result: { workflowID: "w", status: "completed", artifacts: { code: "x", review: "y" }, output: undefined },
      }),
    ).toBe("✔ completed — artifacts: code, review");
  });

  it("renders workflow failure", () => {
    const event = {
      type: "workflow.failed",
      workflowID: "w",
      error: new WorkflowError({ code: "RUN_FAILED", message: "boom" }),
    } as WorkflowEvent;
    expect(wf(event)).toBe("✗ workflow failed: boom");
  });

  it("returns undefined for text deltas", () => {
    expect(
      wf({ type: "step.event", workflowID: "w", stepID: "s", event: { type: "text.delta", text: "hi" } }),
    ).toBeUndefined();
  });

  it("renders tool lines only in verbose mode", () => {
    const event = {
      type: "step.event",
      workflowID: "w",
      stepID: "s",
      event: { type: "tool.started", tool: "read", input: {} },
    } as WorkflowEvent;
    expect(wf(event, false)).toBeUndefined();
    expect(wf(event, true)).toBe("⚙ read");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `mise run test -- test/render.test.ts`
Expected: FAIL — cannot resolve `../examples/render`.

- [ ] **Step 3: Implement `examples/render.ts`**

```ts
import type { FoundryEvent } from "../src/runtime/events";
import type { WorkflowEvent } from "../src/orchestration/events";

function describeStepEvent(event: FoundryEvent): string | undefined {
  switch (event.type) {
    case "tool.started":
      return `⚙ ${event.tool}`;
    case "tool.completed":
      return `⚙ ${event.tool} ✓`;
    case "tool.failed":
      return `⚙ ${event.tool} ✗`;
    default:
      return undefined;
  }
}

export function describeEvent(event: WorkflowEvent, verbose: boolean): string | undefined {
  switch (event.type) {
    case "workflow.started":
      return `▶ ${event.workflowID}`;
    case "step.started": {
      const loop = event.loopID ? ` [${event.loopID} #${(event.iteration ?? 0) + 1}]` : "";
      return `→ ${event.stepID} (${event.agentID})${loop}`;
    }
    case "step.completed":
      return `✓ ${event.stepID} → ${event.artifact.name}`;
    case "step.skipped":
      return `· ${event.stepID} (skipped)`;
    case "loop.started":
      return `↻ ${event.loopID}`;
    case "loop.iteration":
      return `  · iteration ${event.iteration + 1}`;
    case "loop.completed":
      return `✓ ${event.loopID} — ${event.iterations} iteration(s), ${event.converged ? "converged" : "not converged"}`;
    case "step.failed":
      return `✗ ${event.stepID} failed: ${event.error.message}`;
    case "workflow.completed":
      return `✔ ${event.result.status} — artifacts: ${Object.keys(event.result.artifacts).join(", ")}`;
    case "workflow.failed":
      return `✗ workflow failed: ${event.error.message}`;
    case "step.event":
      return verbose ? describeStepEvent(event.event) : undefined;
    default:
      return undefined;
  }
}

export interface RendererOptions {
  verbose: boolean;
  write: (chunk: string) => void;
}

export function createRenderer(options: RendererOptions): (event: WorkflowEvent) => void {
  let streaming = false;

  return (event) => {
    if (event.type === "step.event" && event.event.type === "text.delta") {
      if (options.verbose) {
        options.write(event.event.text);
        streaming = true;
      }
      return;
    }

    const line = describeEvent(event, options.verbose);
    if (line === undefined) return;
    if (streaming) {
      options.write("\n");
      streaming = false;
    }
    options.write(`${line}\n`);
  };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `mise run test -- test/render.test.ts`
Expected: PASS — 11 tests pass.

- [ ] **Step 5: Run the full suite and typecheck**

Run: `mise run test && mise run typecheck`
Expected: full suite PASS; exit 0.

- [ ] **Step 6: Commit**

```bash
git add examples/render.ts test/render.test.ts
git commit -m "feat: add workflow event renderer for the factory runner"
```

---

### Task 2: Wire the runner

**Files:**
- Modify: `examples/factory.ts`

**Interfaces:**
- Consumes: `createRenderer` from `./render.ts`; `streamWorkflow` from `../dist/index.js`.
- Produces: a runner that streams and renders, with `--verbose`/`-v`/`FOUNDRY_VERBOSE=1`.

- [ ] **Step 1: Update the runner**

In `examples/factory.ts`:

1. Change the `../dist/index.js` import to use `streamWorkflow` instead of `runWorkflow`:

```ts
import {
  createFoundry,
  defineModelPolicy,
  defineWorkflow,
  loadAgents,
  streamWorkflow,
} from "../dist/index.js";
import { createRenderer } from "./render.ts";
```

2. Update the header comment's usage line to mention verbose:

```ts
 * Usage: mise run factory -- <targetDir> "<idea>" [--verbose]
```

3. After parsing args, extract the verbose flag and separate the positional args:

```ts
const args = process.argv.slice(2);
const verbose = args.includes("--verbose") || args.includes("-v") || process.env.FOUNDRY_VERBOSE === "1";
const positional = args.filter((arg) => arg !== "--verbose" && arg !== "-v");
const [targetArg, ...ideaParts] = positional;
const idea = ideaParts.join(" ").trim();

if (!targetArg || !idea) {
  console.error('Usage: mise run factory -- <targetDir> "<idea>" [--verbose]');
  process.exit(1);
}
```

4. Replace the `runWorkflow(...)` block with streaming + rendering. The whole tail becomes:

```ts
console.log(`target: ${targetArg}`);
console.log(`idea:   "${idea}"`);

const render = createRenderer({ verbose, write: (chunk) => process.stdout.write(chunk) });

const foundry = await createFoundry({ modelPolicy, agents });
try {
  for await (const event of streamWorkflow(foundry, factory, { prompt: idea, directory: targetArg })) {
    render(event);
  }
} finally {
  await foundry.close();
}
```

- [ ] **Step 2: Build and run the default suite / typecheck**

Run: `mise run test && mise run typecheck`
Expected: full suite PASS; exit 0.

- [ ] **Step 3: Manual run (opt-in, real model)**

Run:

```bash
mise run factory -- /tmp/foundry-progress "Create a file named hello.txt containing the text 'hello world'."
```

Expected: a `target:`/`idea:` preamble, then progress lines (`▶ factory`, `→ architect (architect)`, `✓ architect → plan`, … `↻ review`, loop iterations, `✔ completed — artifacts: code, review`). The run writes `/tmp/foundry-progress/hello.txt`.

Then run with verbose:

```bash
FOUNDRY_VERBOSE=1 mise run factory -- /tmp/foundry-progress2 "Create a file named hello.txt containing the text 'hello world'."
```

Expected: the same lines, plus streamed model text and `⚙ <tool>` lines.

- [ ] **Step 4: Commit**

```bash
git add examples/factory.ts
git commit -m "feat: stream and render factory runner progress"
```

---

## Self-Review

**Spec coverage:**
- Minimal output (event → line table) → Task 1 `describeEvent` + tests.
- Verbose (streamed text + tool lines) → Task 1 `createRenderer` glue + `describeStepEvent`.
- Runner wiring, flag parsing, preamble → Task 2.
- No new deps; no core/public API change → both tasks confined to `examples/` + `test/render.test.ts`.

**Placeholder scan:** No `TBD`/`TODO`; all code and commands concrete.

**Type consistency:** `describeEvent`/`createRenderer` defined once in Task 1; `WorkflowEvent`/`FoundryEvent` come from the existing source modules. The runner imports `streamWorkflow`/`createRenderer` and calls `createRenderer({ verbose, write })` and `render(event)`.
