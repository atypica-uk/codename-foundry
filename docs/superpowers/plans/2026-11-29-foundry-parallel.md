# Foundry Parallel Groups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `parallel` node (concurrent branches, wait-all join) to the orchestration layer, enabling the review-panel pattern.

**Architecture:** `WorkflowNode` gains `ParallelDescriptor`. The runner runs branches concurrently (`allSettled`), interleaving their events through a small async queue, then joins (emitting `parallel.completed`) and continues and fails the workflow if any branch failed. Artifacts are distinct per branch (no shadowing).

**Tech Stack:** TypeScript, Node 24, vitest, tsup, mise.

## Global Constraints

- Node 24; run tasks with `mise`. Tests: `mise run test -- <path>`. Typecheck: `mise run typecheck`.
- No code comments in `src/` or `test/`.
- Pure orchestration modules must not import `@opencode/*`.
- All validation failures throw `FoundryError` with code `INVALID_DESCRIPTOR`.
- Existing linear/loop workflows must keep validating and running.
- Every task ends with a commit. Each task is delivered as its own PR (reviewed independently, merged by the controller).

---

### Task 1: Parallel groups (types, validation, events, runner) + unit tests

**Files:**
- Modify: `src/orchestration/workflow.ts`
- Modify: `src/orchestration/events.ts`
- Modify: `src/orchestration/run.ts`
- Modify: `src/index.ts`
- Test: `test/orchestration/workflow.test.ts`, `test/orchestration/run.test.ts`, `test/orchestration/events.test.ts`

**Interfaces:**
- Produces: `ParallelDescriptor`, `type WorkflowNode = StepDescriptor | LoopDescriptor | ParallelDescriptor`; events `parallel.started`/`parallel.completed`; `parallelID?` on step events; `createEventQueue` (internal).

- [ ] **Step 1: Rewrite `src/orchestration/workflow.ts`**

Replace its contents with (this factors the per-step field checks into `validateStepShape` and adds the parallel block):

```ts
import { FoundryError } from "../runtime/errors";
import type { Attachment } from "../runtime/events";
import type { ArtifactSpec } from "./artifacts";

export interface WorkflowInput {
  prompt: string;
  directory?: string;
  files?: Attachment[];
  signal?: AbortSignal;
}

export interface WorkflowContext {
  input: WorkflowInput;
  artifacts: Readonly<Record<string, unknown>>;
}

export type StepPromptContext = WorkflowContext;

export interface StepDescriptor {
  id: string;
  agent: string;
  consumes?: string[];
  produces: ArtifactSpec;
  prompt: (ctx: WorkflowContext) => string;
  when?: (ctx: WorkflowContext) => boolean;
}

export interface LoopDescriptor {
  type: "loop";
  id: string;
  until: (ctx: WorkflowContext) => boolean;
  maxIterations: number;
  steps: StepDescriptor[];
}

export interface ParallelDescriptor {
  type: "parallel";
  id: string;
  steps: StepDescriptor[];
}

export type WorkflowNode = StepDescriptor | LoopDescriptor | ParallelDescriptor;

export interface WorkflowDescriptor {
  id: string;
  description?: string;
  steps: WorkflowNode[];
  output?: string | string[];
}

function invalid(message: string): never {
  throw new FoundryError({ code: "INVALID_DESCRIPTOR", message });
}

function isLoop(node: WorkflowNode): node is LoopDescriptor {
  return (node as LoopDescriptor).type === "loop";
}

function isParallel(node: WorkflowNode): node is ParallelDescriptor {
  return (node as ParallelDescriptor).type === "parallel";
}

export function defineWorkflow(workflow: WorkflowDescriptor): WorkflowDescriptor {
  if (typeof workflow.id !== "string" || workflow.id.length === 0) {
    invalid("Workflow id is required");
  }
  if (!Array.isArray(workflow.steps) || workflow.steps.length === 0) {
    invalid(`Workflow "${workflow.id}" must have at least one step`);
  }

  const ids = new Set<string>();
  const known = new Set<string>();

  const validateStepShape = (step: StepDescriptor): void => {
    if (!step || typeof step !== "object") invalid("Step entry must be an object");
    if (typeof step.id !== "string" || step.id.length === 0) invalid("Step id is required");
    if (ids.has(step.id)) invalid(`Duplicate id "${step.id}"`);
    ids.add(step.id);
    if (typeof step.agent !== "string" || step.agent.length === 0) {
      invalid(`Step "${step.id}" requires an agent`);
    }
    if (typeof step.prompt !== "function") invalid(`Step "${step.id}" requires a prompt function`);
    if (step.when !== undefined && typeof step.when !== "function") {
      invalid(`Step "${step.id}" when must be a function`);
    }
    if (!step.produces || typeof step.produces.name !== "string" || step.produces.name.length === 0) {
      invalid(`Step "${step.id}" requires produces.name`);
    }
  };

  const checkConsumes = (step: StepDescriptor, available: Set<string>): void => {
    for (const name of step.consumes ?? []) {
      if (!available.has(name)) {
        invalid(`Step "${step.id}" consumes artifact "${name}" which is not available`);
      }
    }
  };

  const topScope = new Set<string>();
  for (const node of workflow.steps) {
    if (!node || typeof node !== "object") invalid("Workflow entry must be an object");

    if (isLoop(node)) {
      if (typeof node.id !== "string" || node.id.length === 0) invalid("Loop id is required");
      if (ids.has(node.id)) invalid(`Duplicate id "${node.id}"`);
      ids.add(node.id);
      if (typeof node.until !== "function") invalid(`Loop "${node.id}" requires an until function`);
      if (!Number.isInteger(node.maxIterations) || node.maxIterations < 1) {
        invalid(`Loop "${node.id}" requires maxIterations to be a positive integer`);
      }
      if (!Array.isArray(node.steps) || node.steps.length === 0) {
        invalid(`Loop "${node.id}" must have at least one step`);
      }
      const bodyScope = new Set<string>();
      for (const bodyStep of node.steps) {
        if (isLoop(bodyStep as unknown as WorkflowNode) || isParallel(bodyStep as unknown as WorkflowNode)) {
          invalid(`Loop "${node.id}" must not contain nested nodes`);
        }
        validateStepShape(bodyStep);
        if (bodyScope.has(bodyStep.produces.name)) {
          invalid(`Duplicate artifact "${bodyStep.produces.name}" in the same scope`);
        }
        checkConsumes(bodyStep, known);
        bodyScope.add(bodyStep.produces.name);
        known.add(bodyStep.produces.name);
      }
      continue;
    }

    if (isParallel(node)) {
      if (typeof node.id !== "string" || node.id.length === 0) invalid("Parallel id is required");
      if (ids.has(node.id)) invalid(`Duplicate id "${node.id}"`);
      ids.add(node.id);
      if (!Array.isArray(node.steps) || node.steps.length === 0) {
        invalid(`Parallel "${node.id}" must have at least one step`);
      }
      const groupScope = new Set<string>();
      for (const branch of node.steps) {
        if (isLoop(branch as unknown as WorkflowNode) || isParallel(branch as unknown as WorkflowNode)) {
          invalid(`Parallel "${node.id}" must not contain nested nodes`);
        }
        validateStepShape(branch);
        if (groupScope.has(branch.produces.name) || known.has(branch.produces.name)) {
          invalid(`Parallel "${node.id}" branch "${branch.id}" artifact "${branch.produces.name}" is already produced`);
        }
        checkConsumes(branch, known);
        groupScope.add(branch.produces.name);
      }
      for (const name of groupScope) known.add(name);
      continue;
    }

    validateStepShape(node);
    if (topScope.has(node.produces.name)) {
      invalid(`Duplicate artifact "${node.produces.name}" in the same scope`);
    }
    checkConsumes(node, known);
    topScope.add(node.produces.name);
    known.add(node.produces.name);
  }

  if (workflow.output !== undefined) {
    const names = Array.isArray(workflow.output) ? workflow.output : [workflow.output];
    for (const name of names) {
      if (!known.has(name)) invalid(`Workflow output "${name}" is not produced by any step`);
    }
  }
  return workflow;
}
```

- [ ] **Step 2: Extend `src/orchestration/events.ts`**

Replace the `WorkflowEvent` union with (adds `parallelID?` to step events and the two parallel variants):

```ts
export type WorkflowEvent =
  | { type: "workflow.started"; workflowID: string; runID: string }
  | { type: "step.started"; workflowID: string; stepID: string; agentID: string; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "step.event"; workflowID: string; stepID: string; event: FoundryEvent; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "step.completed"; workflowID: string; stepID: string; artifact: { name: string; value: unknown }; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "step.skipped"; workflowID: string; stepID: string; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "step.failed"; workflowID: string; stepID: string; error: WorkflowError; loopID?: string; iteration?: number; parallelID?: string }
  | { type: "loop.started"; workflowID: string; loopID: string }
  | { type: "loop.iteration"; workflowID: string; loopID: string; iteration: number }
  | { type: "loop.completed"; workflowID: string; loopID: string; iterations: number; converged: boolean }
  | { type: "parallel.started"; workflowID: string; parallelID: string }
  | { type: "parallel.completed"; workflowID: string; parallelID: string; branches: number; failed: number }
  | { type: "workflow.completed"; workflowID: string; result: WorkflowResult }
  | { type: "workflow.failed"; workflowID: string; error: WorkflowError };
```

- [ ] **Step 3: Rewrite the top of `src/orchestration/run.ts`**

Replace the imports, `LoopTag`, `isLoop`, and `lastProducedName` with:

```ts
import { parseArtifact } from "./artifacts";
import { normalizeError, WorkflowError } from "./errors";
import type { WorkflowEvent, WorkflowInput, WorkflowResult } from "./events";
import type {
  LoopDescriptor,
  ParallelDescriptor,
  StepDescriptor,
  WorkflowDescriptor,
  WorkflowNode,
} from "./workflow";
import type { Foundry } from "../runtime/foundry";
import type { RunResult } from "../runtime/events";
import { newID } from "../runtime/ids";

interface StepTag {
  loopID?: string;
  iteration?: number;
  parallelID?: string;
}

type StepResult =
  | { outcome: "completed" | "skipped" | "aborted"; error?: undefined }
  | { outcome: "failed"; error: WorkflowError };

interface EventQueue<T> {
  push(item: T): void;
  close(): void;
  drain(): AsyncGenerator<T>;
}

function createEventQueue<T>(): EventQueue<T> {
  const buffer: T[] = [];
  let notify: (() => void) | undefined;
  let closed = false;
  const wake = (): void => {
    if (notify) {
      const resolve = notify;
      notify = undefined;
      resolve();
    }
  };
  return {
    push(item) {
      buffer.push(item);
      wake();
    },
    close() {
      closed = true;
      wake();
    },
    async *drain() {
      for (;;) {
        while (buffer.length > 0) yield buffer.shift() as T;
        if (closed) return;
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      }
    },
  };
}

function isLoop(node: WorkflowNode): node is LoopDescriptor {
  return (node as LoopDescriptor).type === "loop";
}

function isParallel(node: WorkflowNode): node is ParallelDescriptor {
  return (node as ParallelDescriptor).type === "parallel";
}

function lastProducedName(workflow: WorkflowDescriptor): string {
  const last = workflow.steps[workflow.steps.length - 1];
  if (isLoop(last) || isParallel(last)) return last.steps[last.steps.length - 1].produces.name;
  return last.produces.name;
}
```

- [ ] **Step 4: Generalize `executeStep`'s tag in `src/orchestration/run.ts`**

Change the `executeStep` signature and `tagFields`:

```ts
async function* executeStep(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  step: StepDescriptor,
  input: WorkflowInput,
  artifacts: Record<string, unknown>,
  tag: StepTag | undefined,
): AsyncGenerator<WorkflowEvent, StepResult> {
  const tagFields: StepTag = tag ?? {};
```

(Leave the rest of `executeStep` unchanged — the `...tagFields` spreads now carry `parallelID` when set.)

- [ ] **Step 5: Add the parallel branch to `streamWorkflow` and a `runBranch` helper**

In `src/orchestration/run.ts`, add this helper above `streamWorkflow`:

```ts
async function runBranch(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  step: StepDescriptor,
  input: WorkflowInput,
  artifacts: Record<string, unknown>,
  queue: EventQueue<WorkflowEvent>,
  parallelID: string,
): Promise<StepResult> {
  const generator = executeStep(foundry, workflow, step, input, artifacts, { parallelID });
  try {
    let next = await generator.next();
    while (!next.done) {
      queue.push(next.value);
      next = await generator.next();
    }
    return next.value;
  } catch (error) {
    const failure = normalizeError(error, "RUN_FAILED");
    queue.push({
      type: "step.failed",
      workflowID: workflow.id,
      stepID: step.id,
      error: failure,
      parallelID,
    });
    return { outcome: "failed", error: failure };
  }
}
```

Then, inside the `for (const node of workflow.steps)` loop in `streamWorkflow`, replace the existing loop-node `if (isLoop(node)) { ... continue; }` block so that it is followed by a parallel block (insert after the loop block's closing `continue; }`, before the sequential `const stepResult = yield* executeStep(...)`):

```ts
    if (isParallel(node)) {
      yield { type: "parallel.started", workflowID: workflow.id, parallelID: node.id };
      const queue = createEventQueue<WorkflowEvent>();
      const branches = node.steps.map((step) =>
        runBranch(foundry, workflow, step, input, artifacts, queue, node.id),
      );
      void Promise.allSettled(branches).then(() => queue.close());

      for await (const event of queue.drain()) {
        yield event;
      }

      const settled = await Promise.allSettled(branches);
      const results: StepResult[] = settled.map((entry) =>
        entry.status === "fulfilled"
          ? entry.value
          : { outcome: "failed", error: normalizeError(entry.reason, "RUN_FAILED") },
      );

      if (input.signal?.aborted || results.some((result) => result.outcome === "aborted")) {
        yield { type: "workflow.completed", workflowID: workflow.id, result: abortedResult(workflow.id, artifacts, loops) };
        return;
      }

      const failures = results.filter(
        (result): result is { outcome: "failed"; error: WorkflowError } => result.outcome === "failed",
      );
      yield {
        type: "parallel.completed",
        workflowID: workflow.id,
        parallelID: node.id,
        branches: node.steps.length,
        failed: failures.length,
      };
      if (failures.length > 0) {
        yield { type: "workflow.failed", workflowID: workflow.id, error: failures[0].error };
        return;
      }
      continue;
    }
```

- [ ] **Step 6: Export `ParallelDescriptor`**

In `src/index.ts`, add `type ParallelDescriptor` to the orchestration workflow export block:

```ts
export {
  defineWorkflow,
  type WorkflowDescriptor,
  type WorkflowNode,
  type StepDescriptor,
  type LoopDescriptor,
  type ParallelDescriptor,
  type WorkflowContext,
  type StepPromptContext,
} from "./orchestration/workflow";
```

- [ ] **Step 7: Write the failing validation tests**

Append to `test/orchestration/workflow.test.ts` inside `describe("defineWorkflow", …)`:

```ts
  it("accepts a valid parallel group", () => {
    const wf = {
      id: "w",
      steps: [
        { id: "seed", agent: "x", produces: { name: "code" }, prompt: () => "s" },
        { id: "panel", type: "parallel" as const, steps: [
          { id: "a", agent: "ra", consumes: ["code"], produces: { name: "fa" }, prompt: () => "a" },
          { id: "b", agent: "rb", consumes: ["code"], produces: { name: "fb" }, prompt: () => "b" },
        ] },
      ],
    };
    expect(defineWorkflow(wf)).toBe(wf);
  });

  it("rejects a parallel group with an empty body", () => {
    expectInvalid(() => defineWorkflow({ id: "w", steps: [{ id: "panel", type: "parallel" as const, steps: [] }] }));
  });

  it("rejects nested nodes inside a parallel group", () => {
    const wf = { id: "w", steps: [{ id: "panel", type: "parallel" as const, steps: [
      { id: "l", type: "loop" as const, until: () => true, maxIterations: 1, steps: [{ id: "x", agent: "a", produces: { name: "n" }, prompt: () => "x" }] },
    ] }] };
    expectInvalid(() => defineWorkflow(wf as never));
  });

  it("rejects duplicate branch artifacts in a parallel group", () => {
    const wf = { id: "w", steps: [{ id: "panel", type: "parallel" as const, steps: [
      { id: "a", agent: "ra", produces: { name: "dup" }, prompt: () => "a" },
      { id: "b", agent: "rb", produces: { name: "dup" }, prompt: () => "b" },
    ] }] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("rejects a parallel branch that shadows a prior artifact", () => {
    const wf = { id: "w", steps: [
      { id: "seed", agent: "x", produces: { name: "code" }, prompt: () => "s" },
      { id: "panel", type: "parallel" as const, steps: [
        { id: "a", agent: "ra", produces: { name: "code" }, prompt: () => "a" },
      ] },
    ] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("rejects a parallel branch consuming a sibling branch output", () => {
    const wf = { id: "w", steps: [{ id: "panel", type: "parallel" as const, steps: [
      { id: "a", agent: "ra", produces: { name: "fa" }, prompt: () => "a" },
      { id: "b", agent: "rb", consumes: ["fa"], produces: { name: "fb" }, prompt: () => "b" },
    ] }] };
    expectInvalid(() => defineWorkflow(wf));
  });
```

- [ ] **Step 8: Write the failing runner tests**

Append to `test/orchestration/run.test.ts` (it already has `fakeFoundry(scripts)` and `completed(output)`; `FoundryError` and `FoundryEvent` are imported). Add:

```ts
describe("streamWorkflow parallel", () => {
  it("runs branches concurrently and merges artifacts", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "seed", agent: "seeder", produces: { name: "code" }, prompt: () => "s" },
        { id: "panel", type: "parallel", steps: [
          { id: "a", agent: "ra", consumes: ["code"], produces: { name: "fa" }, prompt: () => "a" },
          { id: "b", agent: "rb", consumes: ["code"], produces: { name: "fb" }, prompt: () => "b" },
        ] },
      ],
    });
    const { foundry } = fakeFoundry({ seeder: completed("CODE"), ra: completed("A"), rb: completed("B") });

    const events: string[] = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      events.push(event.type);
      if (event.type === "workflow.completed") result = event.result;
    }
    expect(result?.artifacts).toEqual({ code: "CODE", fa: "A", fb: "B" });
    expect(events).toContain("parallel.started");
    expect(events).toContain("parallel.completed");
  });

  it("tags branch step events with the parallelID", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "panel", type: "parallel", steps: [
          { id: "a", agent: "ra", produces: { name: "fa" }, prompt: () => "a" },
        ] },
      ],
    });
    const { foundry } = fakeFoundry({ ra: completed("A") });
    const started: unknown[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      if (event.type === "step.started") started.push(event.parallelID);
    }
    expect(started).toEqual(["panel"]);
  });

  it("runs every branch (wait-all) and fails the workflow if any fails", async () => {
    const failure = { type: "run.failed", error: new FoundryError({ code: "RUN_FAILED", message: "boom" }) } as const;
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "panel", type: "parallel", steps: [
          { id: "a", agent: "ra", produces: { name: "fa" }, prompt: () => "a" },
          { id: "b", agent: "rb", produces: { name: "fb" }, prompt: () => "b" },
        ] },
      ],
    });
    const { foundry } = fakeFoundry({ ra: completed("A"), rb: [failure as never] });

    const stepIDs: string[] = [];
    const types: string[] = [];
    let last;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      types.push(event.type);
      if (event.type === "step.completed") stepIDs.push(event.stepID);
      last = event;
    }
    expect(stepIDs).toContain("a");
    expect(types).toContain("step.failed");
    expect(types).toContain("parallel.completed");
    expect(last?.type).toBe("workflow.failed");
  });

  it("skips a conditional branch without producing an artifact", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "panel", type: "parallel", steps: [
          { id: "a", agent: "ra", produces: { name: "fa" }, prompt: () => "a" },
          { id: "b", agent: "rb", produces: { name: "fb" }, prompt: () => "b", when: () => false },
        ] },
      ],
    });
    const { foundry } = fakeFoundry({ ra: completed("A"), rb: completed("B") });
    const types: string[] = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      types.push(event.type);
      if (event.type === "workflow.completed") result = event.result;
    }
    expect(types).toContain("step.skipped");
    expect(result?.artifacts).toEqual({ fa: "A" });
  });
});
```

- [ ] **Step 9: Extend the events test**

Append to `test/orchestration/events.test.ts` inside its describe:

```ts
  it("covers the parallel lifecycle", () => {
    const events: WorkflowEvent[] = [
      { type: "parallel.started", workflowID: "w", parallelID: "panel" },
      { type: "step.started", workflowID: "w", stepID: "a", agentID: "ra", parallelID: "panel" },
      { type: "parallel.completed", workflowID: "w", parallelID: "panel", branches: 2, failed: 0 },
    ];
    expect(events.map((event) => event.type)).toEqual(["parallel.started", "step.started", "parallel.completed"]);
  });
```

- [ ] **Step 10: Run tests, typecheck, build**

Run: `mise run test && mise run typecheck && mise run build`
Expected: all pass; exit 0; build ok. Confirm the pre-existing 131 tests still pass plus the new ones.

- [ ] **Step 11: Commit**

```bash
git add src/orchestration src/index.ts test/orchestration
git commit -m "feat(orchestration): parallel groups"
```

---

### Task 2: Integration test (review panel)

**Files:**
- Create: `test/integration/parallel.test.ts`

**Interfaces:**
- Consumes: `createFoundry`, `defineModelPolicy`, `defineWorkflow`, `runWorkflow` from `../../src/index`; `integrationEnabled` from `./env`.

- [ ] **Step 1: Write the integration test**

Create `test/integration/parallel.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  createFoundry,
  defineModelPolicy,
  defineWorkflow,
  runWorkflow,
} from "../../src/index";
import { integrationEnabled } from "./env";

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

const reviewer = {
  id: "reviewer",
  description: "Reviews code",
  system: "Review the requested code and produce a short list of findings.",
};

describeIntegration("parallel review panel (integration)", () => {
  it("runs independent reviewer branches and joins their artifacts", async () => {
    const workflow = defineWorkflow({
      id: "panel",
      steps: [
        { id: "seed", agent: "reviewer", produces: { name: "code" }, prompt: () => "Reply with exactly: const x = 1;" },
        { id: "panel", type: "parallel", steps: [
          { id: "correctness", agent: "reviewer", consumes: ["code"], produces: { name: "correctness" },
            prompt: ({ artifacts }) => `Review for correctness:\n${String(artifacts.code)}` },
          { id: "security", agent: "reviewer", consumes: ["code"], produces: { name: "security" },
            prompt: ({ artifacts }) => `Review for security:\n${String(artifacts.code)}` },
          { id: "simplicity", agent: "reviewer", consumes: ["code"], produces: { name: "simplicity" },
            prompt: ({ artifacts }) => `Review for simplicity:\n${String(artifacts.code)}` },
        ] },
      ],
      output: ["correctness", "security", "simplicity"],
    });

    const foundry = await createFoundry({ modelPolicy, agents: [reviewer] });
    try {
      const result = await runWorkflow(foundry, workflow, { prompt: "go" });
      expect(result.status).toBe("completed");
      expect(typeof result.artifacts.correctness).toBe("string");
      expect(typeof result.artifacts.security).toBe("string");
      expect(typeof result.artifacts.simplicity).toBe("string");
    } finally {
      await foundry.close();
    }
  }, 300_000);
});
```

- [ ] **Step 2: Run the default suite, typecheck, and the opt-in integration test**

Run: `mise run test && mise run typecheck`
Run: `mise run test-integration -- test/integration/parallel.test.ts`
Expected: unit suite + typecheck pass; the integration test completes with `status: completed` and all three artifacts present. (Real model; may take a few minutes.)

- [ ] **Step 3: Commit**

```bash
git add test/integration/parallel.test.ts
git commit -m "test: add parallel review panel integration test"
```

---

## Self-Review

**Spec coverage:**
- `ParallelDescriptor` + node union → Task 1 Step 1.
- Events (`parallel.started`/`parallel.completed`, `parallelID` on step events) → Task 1 Step 2.
- Runner: concurrent branches, async-queue interleaving, wait-all, fail-after-all, abort → Task 1 Steps 5 (queue/`runBranch`/parallel block).
- Validation (no nesting, no shadowing, pre-group consumes only, distinct names) → Task 1 Step 1.
- Tag generalization (`LoopTag` → `StepTag`) → Task 1 Steps 3–4.
- Unit + integration tests → Task 1 Steps 7–9, Task 2.
- No `WorkflowResult` change → none added.

**Placeholder scan:** No `TBD`/`TODO`; all code and commands concrete.

**Type consistency:** `ParallelDescriptor`, `WorkflowNode`, `StepTag`, `EventQueue`, `runBranch`, `parallel.started`/`parallel.completed` are defined once and referenced consistently. `WorkflowEvent` step variants carry `parallelID?`; `abortedResult`/`resolveOutput`/`lastProducedName` are updated for the parallel node.
