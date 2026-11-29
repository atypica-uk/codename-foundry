# Foundry Control Flow (Conditions + Loops) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add conditional steps (`when`) and loops (`until` + `maxIterations`) to the orchestration layer, enabling the review-fix loop.

**Architecture:** `WorkflowDescriptor.steps` becomes a union of `StepDescriptor | LoopDescriptor`. The runner walks nodes, executing plain steps and repeating loop bodies; artifacts are latest-wins. Additive and backward compatible for plain-step workflows.

**Tech Stack:** TypeScript, Node 24, vitest, tsup, mise.

## Global Constraints

- Node 24; run tasks with `mise`. Tests: `mise run test -- <path>`. Typecheck: `mise run typecheck`.
- No code comments in `src/` or `test/`.
- Pure orchestration modules must not import `@opencode/*`.
- All validation failures throw `FoundryError` with code `INVALID_DESCRIPTOR`.
- Existing linear workflows must keep validating and running unchanged.
- Every task ends with a commit. Each task is delivered as its own PR (reviewed independently, merged by the controller).

---

### Task 1: Conditional steps (`when`)

**Files:**
- Modify: `src/orchestration/workflow.ts`
- Modify: `src/orchestration/events.ts`
- Modify: `src/orchestration/run.ts`
- Test: `test/orchestration/workflow.test.ts`, `test/orchestration/run.test.ts`

**Interfaces:**
- Consumes: existing `StepDescriptor`, `WorkflowDescriptor`, `WorkflowEvent`.
- Produces: `StepDescriptor.when?: (ctx: StepPromptContext) => boolean`; `WorkflowEvent` gains `{ type: "step.skipped"; workflowID; stepID }`.

- [ ] **Step 1: Write the failing validation test**

Append to `test/orchestration/workflow.test.ts` inside the existing `describe("defineWorkflow", …)`:

```ts
  it("rejects a non-function when", () => {
    const wf = { id: "w", steps: [{ ...step("a", "x", "one"), when: 123 as never }] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("accepts a function when", () => {
    const wf = { id: "w", steps: [{ ...step("a", "x", "one"), when: () => true }] };
    expect(defineWorkflow(wf)).toBe(wf);
  });
```

- [ ] **Step 2: Add `when` to the descriptor and validation**

In `src/orchestration/workflow.ts`, add the field to `StepDescriptor`:

```ts
export interface StepDescriptor {
  id: string;
  agent: string;
  consumes?: string[];
  produces: ArtifactSpec;
  prompt: (ctx: StepPromptContext) => string;
  when?: (ctx: StepPromptContext) => boolean;
}
```

In `defineWorkflow`, after the `prompt` check, add:

```ts
    if (step.when !== undefined && typeof step.when !== "function") {
      invalid(`Step "${step.id}" when must be a function`);
    }
```

- [ ] **Step 3: Write the failing runner test**

Append to `test/orchestration/run.test.ts` inside `describe("streamWorkflow", …)`:

```ts
  it("skips a step whose when predicate is false", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a", when: () => false },
      ],
    });
    const { foundry } = fakeFoundry({ "agent-a": completed("A") });

    const types: string[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) types.push(event.type);

    expect(types).toEqual(["workflow.started", "step.skipped", "workflow.completed"]);
  });

  it("runs a step whose when predicate is true", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a", when: () => true },
      ],
    });
    const { foundry } = fakeFoundry({ "agent-a": completed("A") });
    const result = await runWorkflow(foundry, workflow, { prompt: "go" });
    expect(result.artifacts.one).toBe("A");
  });
```

- [ ] **Step 4: Add the event variant and runner handling**

In `src/orchestration/events.ts`, add to the union (after `step.completed`):

```ts
  | { type: "step.skipped"; workflowID: string; stepID: string }
```

In `src/orchestration/run.ts`, immediately after `yield { type: "workflow.started", … }` and inside the `for (const step of workflow.steps)` loop, before the `foundry.agents.has` check, insert:

```ts
    if (step.when && !step.when({ input, artifacts: { ...artifacts } })) {
      yield { type: "step.skipped", workflowID: workflow.id, stepID: step.id };
      continue;
    }
```

- [ ] **Step 5: Run tests and typecheck**

Run: `mise run test -- test/orchestration/workflow.test.ts test/orchestration/run.test.ts && mise run typecheck`
Expected: PASS; exit 0.

- [ ] **Step 6: Commit**

```bash
git add src/orchestration/workflow.ts src/orchestration/events.ts src/orchestration/run.ts test/orchestration/workflow.test.ts test/orchestration/run.test.ts
git commit -m "feat(orchestration): conditional steps via when"
```

---

### Task 2: Loops

**Files:**
- Modify: `src/orchestration/workflow.ts`
- Modify: `src/orchestration/events.ts`
- Modify: `src/orchestration/run.ts`
- Modify: `src/index.ts`
- Test: `test/orchestration/workflow.test.ts`, `test/orchestration/run.test.ts`, `test/orchestration/events.test.ts`

**Interfaces:**
- Consumes: `StepDescriptor.when` (Task 1).
- Produces:
  - `WorkflowContext`, `type StepPromptContext = WorkflowContext`
  - `LoopDescriptor`, `type WorkflowNode = StepDescriptor | LoopDescriptor`
  - `WorkflowDescriptor.steps: WorkflowNode[]`
  - `WorkflowResult.loops?: Record<string, { iterations: number; converged: boolean }>`
  - events: `loop.started`, `loop.iteration`, `loop.completed`; step events gain `loopID?`/`iteration?`

- [ ] **Step 1: Rewrite `src/orchestration/workflow.ts`**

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

export type WorkflowNode = StepDescriptor | LoopDescriptor;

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

export function defineWorkflow(workflow: WorkflowDescriptor): WorkflowDescriptor {
  if (typeof workflow.id !== "string" || workflow.id.length === 0) {
    invalid("Workflow id is required");
  }
  if (!Array.isArray(workflow.steps) || workflow.steps.length === 0) {
    invalid(`Workflow "${workflow.id}" must have at least one step`);
  }

  const ids = new Set<string>();
  const known = new Set<string>();

  const validateStep = (step: StepDescriptor, scopeProduced: Set<string>): void => {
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
    if (scopeProduced.has(step.produces.name)) {
      invalid(`Duplicate artifact "${step.produces.name}" in the same scope`);
    }
    for (const name of step.consumes ?? []) {
      if (!known.has(name)) {
        invalid(`Step "${step.id}" consumes artifact "${name}" which is not available`);
      }
    }
    scopeProduced.add(step.produces.name);
    known.add(step.produces.name);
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
        if (isLoop(bodyStep as unknown as WorkflowNode)) {
          invalid(`Loop "${node.id}" must not contain nested loops`);
        }
        validateStep(bodyStep, bodyScope);
      }
    } else {
      validateStep(node, topScope);
    }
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

Replace the `WorkflowResult` interface and the `WorkflowEvent` union with:

```ts
export interface WorkflowResult {
  workflowID: string;
  status: "completed" | "aborted";
  artifacts: Record<string, unknown>;
  output: unknown;
  loops?: Record<string, { iterations: number; converged: boolean }>;
}

export type WorkflowEvent =
  | { type: "workflow.started"; workflowID: string; runID: string }
  | { type: "step.started"; workflowID: string; stepID: string; agentID: string; loopID?: string; iteration?: number }
  | { type: "step.event"; workflowID: string; stepID: string; event: FoundryEvent; loopID?: string; iteration?: number }
  | { type: "step.completed"; workflowID: string; stepID: string; artifact: { name: string; value: unknown }; loopID?: string; iteration?: number }
  | { type: "step.skipped"; workflowID: string; stepID: string; loopID?: string; iteration?: number }
  | { type: "step.failed"; workflowID: string; stepID: string; error: WorkflowError; loopID?: string; iteration?: number }
  | { type: "loop.started"; workflowID: string; loopID: string }
  | { type: "loop.iteration"; workflowID: string; loopID: string; iteration: number }
  | { type: "loop.completed"; workflowID: string; loopID: string; iterations: number; converged: boolean }
  | { type: "workflow.completed"; workflowID: string; result: WorkflowResult }
  | { type: "workflow.failed"; workflowID: string; error: WorkflowError };
```

- [ ] **Step 3: Rewrite `src/orchestration/run.ts`**

```ts
import { parseArtifact } from "./artifacts";
import { WorkflowError } from "./errors";
import type { WorkflowEvent, WorkflowInput, WorkflowResult } from "./events";
import type {
  LoopDescriptor,
  StepDescriptor,
  WorkflowContext,
  WorkflowDescriptor,
  WorkflowNode,
} from "./workflow";
import type { Foundry } from "../runtime/foundry";
import type { RunResult } from "../runtime/events";
import { newID } from "../runtime/ids";

interface LoopTag {
  loopID: string;
  iteration: number;
}

type StepResult =
  | { outcome: "completed" | "skipped" | "aborted"; error?: undefined }
  | { outcome: "failed"; error: WorkflowError };

function isLoop(node: WorkflowNode): node is LoopDescriptor {
  return (node as LoopDescriptor).type === "loop";
}

function lastProducedName(workflow: WorkflowDescriptor): string {
  const last = workflow.steps[workflow.steps.length - 1];
  if (isLoop(last)) return last.steps[last.steps.length - 1].produces.name;
  return last.produces.name;
}

function resolveOutput(workflow: WorkflowDescriptor, artifacts: Record<string, unknown>): unknown {
  if (workflow.output === undefined) return artifacts[lastProducedName(workflow)];
  if (Array.isArray(workflow.output)) {
    const out: Record<string, unknown> = {};
    for (const name of workflow.output) out[name] = artifacts[name];
    return out;
  }
  return artifacts[workflow.output];
}

function abortedResult(
  workflowID: string,
  artifacts: Record<string, unknown>,
  loops: Record<string, { iterations: number; converged: boolean }>,
): WorkflowResult {
  return { workflowID, status: "aborted", artifacts: { ...artifacts }, output: undefined, loops };
}

async function* executeStep(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  step: StepDescriptor,
  input: WorkflowInput,
  artifacts: Record<string, unknown>,
  tag: LoopTag | undefined,
): AsyncGenerator<WorkflowEvent, StepResult> {
  const tagFields: { loopID?: string; iteration?: number } = tag
    ? { loopID: tag.loopID, iteration: tag.iteration }
    : {};

  if (step.when && !step.when({ input, artifacts: { ...artifacts } })) {
    yield { type: "step.skipped", workflowID: workflow.id, stepID: step.id, ...tagFields };
    return { outcome: "skipped" };
  }

  if (!foundry.agents.has(step.agent)) {
    const error = new WorkflowError({
      code: "UNKNOWN_AGENT",
      message: `Workflow "${workflow.id}" step "${step.id}" references unknown agent "${step.agent}"`,
      stepID: step.id,
    });
    yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
    return { outcome: "failed", error };
  }

  yield { type: "step.started", workflowID: workflow.id, stepID: step.id, agentID: step.agent, ...tagFields };

  const consumed: Record<string, unknown> = {};
  for (const name of step.consumes ?? []) consumed[name] = artifacts[name];
  const prompt = step.prompt({ input, artifacts: consumed });

  let result: RunResult | undefined;
  for await (const event of foundry.stream(step.agent, {
    prompt,
    directory: input.directory,
    files: input.files,
    signal: input.signal,
  })) {
    yield { type: "step.event", workflowID: workflow.id, stepID: step.id, event, ...tagFields };
    if (event.type === "run.completed") result = event.result;
    if (event.type === "run.failed") {
      const error = new WorkflowError({
        code: event.error.code,
        message: event.error.message,
        details: event.error.details,
        cause: event.error,
        stepID: step.id,
      });
      yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
      return { outcome: "failed", error };
    }
  }

  if (!result) {
    const error = new WorkflowError({
      code: "RUN_FAILED",
      message: `Workflow "${workflow.id}" step "${step.id}" produced no result`,
      stepID: step.id,
    });
    yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
    return { outcome: "failed", error };
  }

  if (result.status === "aborted") return { outcome: "aborted" };

  if (result.status === "failed") {
    const error = new WorkflowError({
      code: "RUN_FAILED",
      message: `Workflow "${workflow.id}" step "${step.id}" failed`,
      stepID: step.id,
    });
    yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
    return { outcome: "failed", error };
  }

  const parsed = parseArtifact(step.produces, result.output);
  if (!parsed.ok) {
    const error = new WorkflowError({
      code: "ARTIFACT_VALIDATION_FAILED",
      message: parsed.message,
      stepID: step.id,
    });
    yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error, ...tagFields };
    return { outcome: "failed", error };
  }

  artifacts[step.produces.name] = parsed.value;
  yield {
    type: "step.completed",
    workflowID: workflow.id,
    stepID: step.id,
    artifact: { name: step.produces.name, value: parsed.value },
    ...tagFields,
  };
  return { outcome: "completed" };
}

export async function* streamWorkflow(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  input: WorkflowInput,
): AsyncIterable<WorkflowEvent> {
  const runID = newID("wf");
  const artifacts: Record<string, unknown> = {};
  const loops: Record<string, { iterations: number; converged: boolean }> = {};

  yield { type: "workflow.started", workflowID: workflow.id, runID };

  for (const node of workflow.steps) {
    if (isLoop(node)) {
      yield { type: "loop.started", workflowID: workflow.id, loopID: node.id };
      let iterations = 0;
      let converged = false;

      for (;;) {
        const tag: LoopTag = { loopID: node.id, iteration: iterations };
        yield { type: "loop.iteration", workflowID: workflow.id, loopID: node.id, iteration: iterations };

        for (const step of node.steps) {
          const stepResult = yield* executeStep(foundry, workflow, step, input, artifacts, tag);
          if (stepResult.outcome === "failed") {
            yield { type: "workflow.failed", workflowID: workflow.id, error: stepResult.error };
            return;
          }
          if (stepResult.outcome === "aborted") {
            yield { type: "workflow.completed", workflowID: workflow.id, result: abortedResult(workflow.id, artifacts, loops) };
            return;
          }
        }

        iterations += 1;
        if (node.until({ input, artifacts: { ...artifacts } })) {
          converged = true;
          break;
        }
        if (iterations >= node.maxIterations) {
          converged = false;
          break;
        }
      }

      loops[node.id] = { iterations, converged };
      yield { type: "loop.completed", workflowID: workflow.id, loopID: node.id, iterations, converged };
      continue;
    }

    const stepResult = yield* executeStep(foundry, workflow, node, input, artifacts, undefined);
    if (stepResult.outcome === "failed") {
      yield { type: "workflow.failed", workflowID: workflow.id, error: stepResult.error };
      return;
    }
    if (stepResult.outcome === "aborted") {
      yield { type: "workflow.completed", workflowID: workflow.id, result: abortedResult(workflow.id, artifacts, loops) };
      return;
    }
  }

  yield {
    type: "workflow.completed",
    workflowID: workflow.id,
    result: {
      workflowID: workflow.id,
      status: "completed",
      artifacts: { ...artifacts },
      output: resolveOutput(workflow, artifacts),
      loops,
    },
  };
}

export async function runWorkflow(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  input: WorkflowInput,
): Promise<WorkflowResult> {
  let last: WorkflowEvent | undefined;
  for await (const event of streamWorkflow(foundry, workflow, input)) {
    last = event;
  }
  if (last?.type === "workflow.completed") return last.result;
  if (last?.type === "workflow.failed") throw last.error;
  throw new WorkflowError({ code: "RUN_FAILED", message: "Workflow produced no terminal event" });
}
```

- [ ] **Step 4: Export the new types**

In `src/index.ts`, extend the orchestration export block:

```ts
export {
  defineWorkflow,
  type WorkflowDescriptor,
  type WorkflowNode,
  type StepDescriptor,
  type LoopDescriptor,
  type WorkflowContext,
  type StepPromptContext,
} from "./orchestration/workflow";
```

- [ ] **Step 5: Write the failing loop validation tests**

Append to `test/orchestration/workflow.test.ts` inside `describe("defineWorkflow", …)`:

```ts
  it("accepts a valid loop", () => {
    const wf = {
      id: "w",
      steps: [
        { id: "a", agent: "x", produces: { name: "one" }, prompt: () => "a" },
        { id: "loop", type: "loop" as const, until: () => true, maxIterations: 2, steps: [
          { id: "b", agent: "y", consumes: ["one"], produces: { name: "two" }, prompt: () => "b" },
        ] },
      ],
    };
    expect(defineWorkflow(wf)).toBe(wf);
  });

  it("rejects a loop with non-positive maxIterations", () => {
    const wf = { id: "w", steps: [{ id: "loop", type: "loop" as const, until: () => true, maxIterations: 0, steps: [{ id: "b", agent: "y", produces: { name: "two" }, prompt: () => "b" }] }] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("rejects a loop with an empty body", () => {
    const wf = { id: "w", steps: [{ id: "loop", type: "loop" as const, until: () => true, maxIterations: 1, steps: [] }] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("rejects a loop without until", () => {
    const wf = { id: "w", steps: [{ id: "loop", type: "loop" as const, maxIterations: 1, steps: [{ id: "b", agent: "y", produces: { name: "two" }, prompt: () => "b" }] } as never] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("rejects nested loops", () => {
    const wf = { id: "w", steps: [{ id: "loop", type: "loop" as const, until: () => true, maxIterations: 1, steps: [{ id: "loop2", type: "loop" as const, until: () => true, maxIterations: 1, steps: [{ id: "b", agent: "y", produces: { name: "two" }, prompt: () => "b" }] }] } as never] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("rejects duplicate ids across a loop and its body", () => {
    const wf = { id: "w", steps: [
      { id: "dup", agent: "x", produces: { name: "one" }, prompt: () => "a" },
      { id: "loop", type: "loop" as const, until: () => true, maxIterations: 1, steps: [{ id: "dup", agent: "y", produces: { name: "two" }, prompt: () => "b" }] },
    ] };
    expectInvalid(() => defineWorkflow(wf));
  });

  it("allows a loop body to shadow an outer artifact", () => {
    const wf = { id: "w", steps: [
      { id: "a", agent: "x", produces: { name: "code" }, prompt: () => "a" },
      { id: "loop", type: "loop" as const, until: () => true, maxIterations: 1, steps: [
        { id: "review", agent: "r", consumes: ["code"], produces: { name: "review" }, prompt: () => "r" },
        { id: "fix", agent: "e", consumes: ["code", "review"], produces: { name: "code" }, prompt: () => "f" },
      ] },
    ] };
    expect(defineWorkflow(wf)).toBe(wf);
  });
```

- [ ] **Step 6: Write the failing loop runner tests**

Append to `test/orchestration/run.test.ts` (this adds a `scriptedFoundry` helper; `defineAgent`, `Foundry`, and `FoundryEvent` are already imported at the top of the file):

```ts
function scriptedFoundry(outputs: Record<string, (call: number) => string>): Foundry {
  const calls: Record<string, number> = {};
  return {
    agents: new Map(Object.keys(outputs).map((id) => [id, defineAgent({ id, description: "d", system: "s" })])),
    run: async () => {
      throw new Error("unused");
    },
    stream: (agent) => {
      const id = String(agent);
      calls[id] = (calls[id] ?? 0) + 1;
      const output = outputs[id](calls[id]);
      return (async function* () {
        yield {
          type: "run.completed",
          result: { runID: "r", sessionID: "s", output, status: "completed" },
        } as FoundryEvent;
      })();
    },
    close: async () => {},
  };
}

describe("streamWorkflow loops", () => {
  it("runs the body until the predicate is true", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "loop",
          type: "loop",
          maxIterations: 5,
          until: ({ artifacts }) => artifacts.count === "3",
          steps: [
            { id: "inc", agent: "counter", produces: { name: "count" }, prompt: () => "x" },
          ],
        },
      ],
    });
    const foundry = scriptedFoundry({ counter: (call) => String(call) });

    const types: string[] = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      types.push(event.type);
      if (event.type === "workflow.completed") result = event.result;
    }

    expect(types).toContain("loop.started");
    expect(types.filter((t) => t === "loop.iteration")).toHaveLength(3);
    expect(result?.loops?.loop).toEqual({ iterations: 3, converged: true });
  });

  it("stops at maxIterations and continues with converged false", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "loop",
          type: "loop",
          maxIterations: 2,
          until: () => false,
          steps: [
            { id: "inc", agent: "counter", produces: { name: "count" }, prompt: () => "x" },
          ],
        },
      ],
    });
    const foundry = scriptedFoundry({ counter: (call) => String(call) });

    const result = await runWorkflow(foundry, workflow, { prompt: "go" });
    expect(result.status).toBe("completed");
    expect(result.loops?.loop).toEqual({ iterations: 2, converged: false });
    expect(result.artifacts.count).toBe("2");
  });

  it("skips a conditional step inside a loop when its predicate is false", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        {
          id: "loop",
          type: "loop",
          maxIterations: 3,
          until: ({ artifacts }) => artifacts.review === "clean",
          steps: [
            { id: "review", agent: "reviewer", produces: { name: "review" }, prompt: () => "r" },
            {
              id: "fix",
              agent: "engineer",
              when: ({ artifacts }) => artifacts.review !== "clean",
              consumes: ["review"],
              produces: { name: "fixed" },
              prompt: () => "f",
            },
          ],
        },
      ],
    });
    const foundry = scriptedFoundry({ reviewer: () => "clean", engineer: () => "fixed" });

    const types: string[] = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) types.push(event.type);

    expect(types).toContain("step.skipped");
    expect(types.filter((t) => t === "loop.iteration")).toHaveLength(1);
  });
});
```

- [ ] **Step 7: Extend the events test**

Append to `test/orchestration/events.test.ts` inside the existing describe:

```ts
  it("covers the loop lifecycle", () => {
    const events: WorkflowEvent[] = [
      { type: "loop.started", workflowID: "w", loopID: "l" },
      { type: "loop.iteration", workflowID: "w", loopID: "l", iteration: 0 },
      { type: "step.skipped", workflowID: "w", stepID: "s", loopID: "l", iteration: 0 },
      { type: "loop.completed", workflowID: "w", loopID: "l", iterations: 1, converged: true },
    ];
    expect(events.map((e) => e.type)).toEqual(["loop.started", "loop.iteration", "step.skipped", "loop.completed"]);
  });
```

- [ ] **Step 8: Run tests, typecheck, build**

Run: `mise run test && mise run typecheck && mise run build`
Expected: all pass; exit 0; build ok.

- [ ] **Step 9: Commit**

```bash
git add src/orchestration src/index.ts test/orchestration
git commit -m "feat(orchestration): loops via until + maxIterations"
```

---

### Task 3: Reference review loop

**Files:**
- Modify: `agents/reviewer.md`
- Modify: `examples/factory.ts`
- Modify: `test/integration/factory.test.ts`
- Modify: `README.md`

**Interfaces:**
- Consumes: control flow from Tasks 1–2.
- Produces: a factory workflow with the review loop; the reviewer emits a `STATUS:` gate marker.

- [ ] **Step 1: Add the gate marker to the reviewer agent**

Replace `agents/reviewer.md` body with:

```md
You are the Reviewer. Review the implementation in the current working directory.
Inspect the code with read/grep/glob. Report logic errors, correctness problems, and
risks, citing file and line where possible. Do not modify files.

End your reply with a final line exactly `STATUS: CLEAN` if there are no blocking
issues, or `STATUS: CHANGES_REQUESTED` if there are.
```

- [ ] **Step 2: Update the factory script**

In `examples/factory.ts`, replace the `factory` workflow with:

```ts
const hasBlocking = (review: unknown) =>
  !String(review ?? "").toUpperCase().includes("STATUS: CLEAN");

const factory = defineWorkflow({
  id: "factory",
  description: "Architect -> Engineer -> (Review -> Fix)*",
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
      produces: { name: "code" },
      prompt: ({ artifacts }) => `Implement this plan:\n\n${String(artifacts.plan)}`,
    },
    {
      id: "review",
      type: "loop",
      maxIterations: 3,
      until: ({ artifacts }) => !hasBlocking(artifacts.review),
      steps: [
        {
          id: "review-code",
          agent: "reviewer",
          consumes: ["code"],
          produces: { name: "review" },
          prompt: ({ artifacts }) =>
            `Review the code:\n\n${String(artifacts.code)}\n\nEnd your reply with a line: STATUS: CLEAN or STATUS: CHANGES_REQUESTED.`,
        },
        {
          id: "fix",
          agent: "engineer",
          when: ({ artifacts }) => hasBlocking(artifacts.review),
          consumes: ["code", "review"],
          produces: { name: "code" },
          prompt: ({ artifacts }) =>
            `Address this review and update the code:\n\n${String(artifacts.review)}`,
        },
      ],
    },
  ],
  output: ["code", "review"],
});
```

- [ ] **Step 3: Update the integration test**

In `test/integration/factory.test.ts`, replace the inline `defineWorkflow({...})` with the same loop-shaped workflow as Step 2 (identical steps), and change the assertions to:

```ts
        expect(result.status).toBe("completed");
        expect(typeof result.artifacts.review).toBe("string");
        expect(result.loops?.review?.iterations ?? 0).toBeGreaterThanOrEqual(1);
        const content = await readFile(join(dir, "hello.txt"), "utf8");
        expect(content.toLowerCase()).toContain("hello");
```

- [ ] **Step 4: Note the loop in the README**

In the "Agent library (reference factory)" section, add after the existing paragraph:

```md
The factory runs Architect → Engineer → a review loop: the Reviewer reviews and the
Engineer fixes, repeating (up to 3 times) until the Reviewer reports `STATUS: CLEAN`.
```

- [ ] **Step 5: Run the default suite, typecheck, and the integration test**

Run: `mise run test && mise run typecheck`
Run: `mise run test-integration -- test/integration/factory.test.ts`
Expected: unit suite + typecheck pass; the integration test completes with `status: completed` and `loops.review.iterations >= 1`.

- [ ] **Step 6: Commit**

```bash
git add agents/reviewer.md examples/factory.ts test/integration/factory.test.ts README.md
git commit -m "feat: factory review loop (review -> fix until clean)"
```

---

## Self-Review

**Spec coverage:**
- Conditional steps (`when`) + `step.skipped` → Task 1.
- Loop descriptor, validation, runner, events, result summary → Task 2.
- Latest-wins artifacts, do-while semantics, maxIterations/continue, abort → Task 2 runner + tests.
- Validation rules (ids, scoping, shadowing, consumes visibility, output) → Task 2.
- Reference factory loop + reviewer marker + integration → Task 3.
- Backward compatibility → Task 1/2 keep plain steps valid; existing tests remain green.

**Placeholder scan:** No `TBD`/`TODO`; all code and commands concrete.

**Type consistency:** `WorkflowContext`/`StepPromptContext`, `WorkflowNode`, `LoopDescriptor`, `WorkflowResult.loops`, and the event variants are defined once (Task 2) and referenced consistently. `run.ts` re-uses `executeStep` for both top-level and loop steps.
