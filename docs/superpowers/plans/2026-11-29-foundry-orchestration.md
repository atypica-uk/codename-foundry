# Foundry Orchestration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a pure `src/orchestration/` module to `@foundry/core` that composes linear workflows of agents with named, typed artifacts, one unified event stream, and fail-fast errors.

**Architecture:** A pure descriptor (`defineWorkflow`) plus runner functions (`runWorkflow`/`streamWorkflow`) layered over the existing `Foundry`. Each step calls `foundry.stream(agentID, …)`, re-emits agent events nested under `step.event`, validates the produced artifact, and stores it in a run-scoped map.

**Tech Stack:** TypeScript (strict, ESM), Node ≥ 24, Zod v4, Vitest, tsup, mise.

## Global Constraints

- Node ≥ 24; ESM only (`"type": "module"` in `package.json`).
- TypeScript `strict: true`, `target: "ES2022"`, `moduleResolution: "Bundler"`.
- Zod major version **4** (`zod@^4`).
- Only `src/bridge/**` and `src/runtime/**` may import `@opencode/*`. `src/orchestration/**` must NOT import `@opencode/*` (it consumes the core `Foundry`).
- No code comments in source files.
- Tests live under `test/` mirroring `src/`; run with `mise run test` (== `pnpm exec vitest run`); typecheck with `mise run typecheck`.
- Every task ends with a commit.

---

## File Structure

```
src/
  orchestration/
    artifacts.ts   # ArtifactSpec + parseArtifact (internal)
    errors.ts      # WorkflowError
    events.ts      # WorkflowInput, WorkflowResult, WorkflowEvent
    workflow.ts    # WorkflowDescriptor, StepDescriptor, StepPromptContext, defineWorkflow
    run.ts         # runWorkflow, streamWorkflow
    index.ts       # module barrel
test/
  orchestration/
    errors.test.ts
    artifacts.test.ts
    workflow.test.ts
    events.test.ts
    run.test.ts
  integration/
    workflow.test.ts   # opt-in, real OpenRouter
```

Shared signatures (defined in the task that produces them):

```ts
interface ArtifactSpec { name: string; schema?: ZodType }
type ArtifactParseResult = { ok: true; value: unknown } | { ok: false; message: string }
class WorkflowError extends FoundryError { readonly stepID?: string }
interface WorkflowInput { prompt: string; directory?: string; files?: Attachment[]; signal?: AbortSignal }
interface WorkflowResult { workflowID: string; status: "completed"|"aborted"|"failed"; artifacts: Record<string, unknown>; output: unknown; error?: WorkflowError }
type WorkflowEvent = <union in Task 4>
interface StepPromptContext { input: WorkflowInput; artifacts: Readonly<Record<string, unknown>> }
interface StepDescriptor { id; agent; consumes?; produces: ArtifactSpec; prompt(ctx): string }
interface WorkflowDescriptor { id; description?; steps: StepDescriptor[]; output?: string | string[] }
defineWorkflow(w): WorkflowDescriptor
runWorkflow(foundry, workflow, input): Promise<WorkflowResult>
streamWorkflow(foundry, workflow, input): AsyncIterable<WorkflowEvent>
```

---

### Task 1: WorkflowError

**Files:**
- Modify: `src/runtime/errors.ts`
- Create: `src/orchestration/errors.ts`
- Test: `test/orchestration/errors.test.ts`

**Interfaces:**
- Consumes: `FoundryError`, `FoundryErrorOptions` (core `src/runtime/errors.ts`)
- Produces: `class WorkflowError extends FoundryError` with `readonly stepID?: string`; `interface WorkflowErrorOptions extends FoundryErrorOptions { stepID?: string }`

- [ ] **Step 1: Add the new error code**

In `src/runtime/errors.ts`, change the `FoundryErrorCode` union to:

```ts
export type FoundryErrorCode =
  | "INVALID_DESCRIPTOR"
  | "UNKNOWN_AGENT"
  | "RUNTIME_BOOT_FAILED"
  | "RUN_FAILED"
  | "ARTIFACT_VALIDATION_FAILED";
```

- [ ] **Step 2: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { FoundryError, isFoundryError } from "../../src/runtime/errors";
import { WorkflowError } from "../../src/orchestration/errors";

describe("WorkflowError", () => {
  it("is a FoundryError carrying a code and stepID", () => {
    const err = new WorkflowError({ code: "RUN_FAILED", message: "boom", stepID: "s1" });
    expect(err).toBeInstanceOf(FoundryError);
    expect(isFoundryError(err)).toBe(true);
    expect(err.code).toBe("RUN_FAILED");
    expect(err.stepID).toBe("s1");
    expect(err.name).toBe("WorkflowError");
  });

  it("allows an omitted stepID", () => {
    expect(new WorkflowError({ code: "RUN_FAILED", message: "x" }).stepID).toBeUndefined();
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `mise run test test/orchestration/errors.test.ts`
Expected: FAIL — cannot resolve `../../src/orchestration/errors`.

- [ ] **Step 4: Implement `src/orchestration/errors.ts`**

```ts
import { FoundryError, type FoundryErrorOptions } from "../runtime/errors";

export interface WorkflowErrorOptions extends FoundryErrorOptions {
  stepID?: string;
}

export class WorkflowError extends FoundryError {
  readonly stepID?: string;

  constructor(options: WorkflowErrorOptions) {
    super(options);
    this.name = "WorkflowError";
    this.stepID = options.stepID;
  }
}
```

- [ ] **Step 5: Run tests and typecheck**

Run: `mise run test test/orchestration/errors.test.ts && mise run typecheck`
Expected: 2 tests PASS; no type errors.

- [ ] **Step 6: Commit**

```bash
git add src/runtime/errors.ts src/orchestration/errors.ts test/orchestration/errors.test.ts
git commit -m "feat: add WorkflowError and artifact validation error code"
```

---

### Task 2: Artifact parsing

**Files:**
- Create: `src/orchestration/artifacts.ts`
- Test: `test/orchestration/artifacts.test.ts`

**Interfaces:**
- Consumes: `zod` (`ZodType`)
- Produces: `interface ArtifactSpec { name: string; schema?: ZodType }`; `type ArtifactParseResult = { ok: true; value: unknown } | { ok: false; message: string }`; `parseArtifact(spec: ArtifactSpec, output: string): ArtifactParseResult`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseArtifact } from "../../src/orchestration/artifacts";

describe("parseArtifact", () => {
  it("passes through the string when no schema is set", () => {
    expect(parseArtifact({ name: "a" }, "hello")).toEqual({ ok: true, value: "hello" });
  });

  it("parses and validates JSON when a schema is set", () => {
    const spec = { name: "plan", schema: z.object({ title: z.string() }) };
    expect(parseArtifact(spec, '{"title":"x"}')).toEqual({ ok: true, value: { title: "x" } });
  });

  it("fails on invalid JSON", () => {
    const spec = { name: "plan", schema: z.object({ title: z.string() }) };
    const result = parseArtifact(spec, "not json");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("plan");
  });

  it("fails on schema mismatch", () => {
    const spec = { name: "plan", schema: z.object({ title: z.string() }) };
    expect(parseArtifact(spec, '{"title":1}').ok).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `mise run test test/orchestration/artifacts.test.ts`
Expected: FAIL — cannot resolve `../../src/orchestration/artifacts`.

- [ ] **Step 3: Implement `src/orchestration/artifacts.ts`**

```ts
import type { ZodType } from "zod";

export interface ArtifactSpec {
  name: string;
  schema?: ZodType;
}

export type ArtifactParseResult =
  | { ok: true; value: unknown }
  | { ok: false; message: string };

export function parseArtifact(spec: ArtifactSpec, output: string): ArtifactParseResult {
  if (!spec.schema) return { ok: true, value: output };
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return { ok: false, message: `Artifact "${spec.name}" is not valid JSON` };
  }
  const result = spec.schema.safeParse(parsed);
  if (!result.success) {
    return { ok: false, message: `Artifact "${spec.name}" failed schema validation` };
  }
  return { ok: true, value: result.data };
}
```

- [ ] **Step 4: Run tests and typecheck**

Run: `mise run test test/orchestration/artifacts.test.ts && mise run typecheck`
Expected: 4 tests PASS; no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/orchestration/artifacts.ts test/orchestration/artifacts.test.ts
git commit -m "feat: add artifact parsing and validation"
```

---

### Task 3: Workflow descriptor & validation

**Files:**
- Create: `src/orchestration/workflow.ts`
- Test: `test/orchestration/workflow.test.ts`

**Interfaces:**
- Consumes: `FoundryError` (`../runtime/errors`); `ArtifactSpec` (Task 2); `Attachment` (`../runtime/events`)
- Produces: `WorkflowInput`, `StepPromptContext`, `StepDescriptor`, `WorkflowDescriptor`, `defineWorkflow(workflow: WorkflowDescriptor): WorkflowDescriptor`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { defineWorkflow } from "../../src/orchestration/workflow";
import { FoundryError } from "../../src/runtime/errors";

const step = (id: string, agent: string, produces: string, consumes?: string[]) => ({
  id,
  agent,
  consumes,
  produces: { name: produces },
  prompt: () => "do the thing",
});

describe("defineWorkflow", () => {
  it("returns the descriptor unchanged for a valid workflow", () => {
    const wf = { id: "w", steps: [step("a", "agent-a", "art-a"), step("b", "agent-b", "art-b", ["art-a"])] };
    expect(defineWorkflow(wf)).toBe(wf);
  });

  it("throws INVALID_DESCRIPTOR for duplicate step ids", () => {
    const wf = { id: "w", steps: [step("a", "x", "one"), step("a", "y", "two")] };
    expect(() => defineWorkflow(wf)).toThrowError(FoundryError);
  });

  it("throws INVALID_DESCRIPTOR for duplicate artifact names", () => {
    const wf = { id: "w", steps: [step("a", "x", "dup"), step("b", "y", "dup")] };
    expect(() => defineWorkflow(wf)).toThrowError(FoundryError);
  });

  it("throws when a step consumes an artifact not produced earlier", () => {
    const wf = { id: "w", steps: [step("a", "x", "one", ["missing"]), step("b", "y", "two")] };
    try {
      defineWorkflow(wf);
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(FoundryError);
      expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("throws when output references an unknown artifact", () => {
    const wf = { id: "w", steps: [step("a", "x", "one")], output: "nope" };
    expect(() => defineWorkflow(wf)).toThrowError(FoundryError);
  });

  it("throws when there are no steps", () => {
    expect(() => defineWorkflow({ id: "w", steps: [] })).toThrowError(FoundryError);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `mise run test test/orchestration/workflow.test.ts`
Expected: FAIL — cannot resolve `../../src/orchestration/workflow`.

- [ ] **Step 3: Implement `src/orchestration/workflow.ts`**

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

export interface StepPromptContext {
  input: WorkflowInput;
  artifacts: Readonly<Record<string, unknown>>;
}

export interface StepDescriptor {
  id: string;
  agent: string;
  consumes?: string[];
  produces: ArtifactSpec;
  prompt: (ctx: StepPromptContext) => string;
}

export interface WorkflowDescriptor {
  id: string;
  description?: string;
  steps: StepDescriptor[];
  output?: string | string[];
}

function invalid(message: string): never {
  throw new FoundryError({ code: "INVALID_DESCRIPTOR", message });
}

export function defineWorkflow(workflow: WorkflowDescriptor): WorkflowDescriptor {
  if (typeof workflow.id !== "string" || workflow.id.length === 0) {
    invalid("Workflow id is required");
  }
  if (!Array.isArray(workflow.steps) || workflow.steps.length === 0) {
    invalid(`Workflow "${workflow.id}" must have at least one step`);
  }
  const stepIds = new Set<string>();
  const produced = new Set<string>();
  for (const step of workflow.steps) {
    if (typeof step.id !== "string" || step.id.length === 0) invalid("Step id is required");
    if (stepIds.has(step.id)) invalid(`Duplicate step id "${step.id}"`);
    stepIds.add(step.id);
    if (typeof step.agent !== "string" || step.agent.length === 0) {
      invalid(`Step "${step.id}" requires an agent`);
    }
    if (typeof step.prompt !== "function") invalid(`Step "${step.id}" requires a prompt function`);
    if (!step.produces || typeof step.produces.name !== "string" || step.produces.name.length === 0) {
      invalid(`Step "${step.id}" requires produces.name`);
    }
    if (produced.has(step.produces.name)) invalid(`Duplicate artifact "${step.produces.name}"`);
    for (const name of step.consumes ?? []) {
      if (!produced.has(name)) {
        invalid(`Step "${step.id}" consumes artifact "${name}" not produced by an earlier step`);
      }
    }
    produced.add(step.produces.name);
  }
  if (workflow.output !== undefined) {
    const names = Array.isArray(workflow.output) ? workflow.output : [workflow.output];
    for (const name of names) {
      if (!produced.has(name)) invalid(`Workflow output "${name}" is not produced by any step`);
    }
  }
  return workflow;
}
```

- [ ] **Step 4: Run tests and typecheck**

Run: `mise run test test/orchestration/workflow.test.ts && mise run typecheck`
Expected: 6 tests PASS; no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/orchestration/workflow.ts test/orchestration/workflow.test.ts
git commit -m "feat: add workflow descriptor and validation"
```

---

### Task 4: Event & I/O types

**Files:**
- Create: `src/orchestration/events.ts`
- Test: `test/orchestration/events.test.ts`

**Interfaces:**
- Consumes: `FoundryEvent` (`../runtime/events`); `WorkflowError` (Task 1); re-exports `WorkflowInput` (Task 3)
- Produces: `WorkflowInput` (re-exported), `WorkflowResult`, `WorkflowEvent`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import type { WorkflowEvent } from "../../src/orchestration/events";
import { WorkflowError } from "../../src/orchestration/errors";

const stepError = new WorkflowError({ code: "RUN_FAILED", message: "x", stepID: "s1" });

describe("WorkflowEvent", () => {
  it("covers the orchestration lifecycle with discriminated variants", () => {
    const events: WorkflowEvent[] = [
      { type: "workflow.started", workflowID: "w", runID: "run_1" },
      { type: "step.started", workflowID: "w", stepID: "s1", agentID: "a" },
      { type: "step.event", workflowID: "w", stepID: "s1", event: { type: "text.delta", text: "hi" } },
      { type: "step.completed", workflowID: "w", stepID: "s1", artifact: { name: "art", value: 1 } },
      { type: "step.failed", workflowID: "w", stepID: "s1", error: stepError },
      {
        type: "workflow.completed",
        workflowID: "w",
        result: { workflowID: "w", status: "completed", artifacts: {}, output: undefined },
      },
      { type: "workflow.failed", workflowID: "w", error: stepError },
    ];
    expect(events.map((e) => e.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.event",
      "step.completed",
      "step.failed",
      "workflow.completed",
      "workflow.failed",
    ]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `mise run test test/orchestration/events.test.ts`
Expected: FAIL — cannot resolve `../../src/orchestration/events`.

- [ ] **Step 3: Implement `src/orchestration/events.ts`**

```ts
import type { FoundryEvent } from "../runtime/events";
import type { WorkflowError } from "./errors";

export type { WorkflowInput } from "./workflow";

export interface WorkflowResult {
  workflowID: string;
  status: "completed" | "aborted" | "failed";
  artifacts: Record<string, unknown>;
  output: unknown;
  error?: WorkflowError;
}

export type WorkflowEvent =
  | { type: "workflow.started"; workflowID: string; runID: string }
  | { type: "step.started"; workflowID: string; stepID: string; agentID: string }
  | { type: "step.event"; workflowID: string; stepID: string; event: FoundryEvent }
  | { type: "step.completed"; workflowID: string; stepID: string; artifact: { name: string; value: unknown } }
  | { type: "step.failed"; workflowID: string; stepID: string; error: WorkflowError }
  | { type: "workflow.completed"; workflowID: string; result: WorkflowResult }
  | { type: "workflow.failed"; workflowID: string; error: WorkflowError };
```

- [ ] **Step 4: Run tests and typecheck**

Run: `mise run test test/orchestration/events.test.ts && mise run typecheck`
Expected: 1 test PASS; no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/orchestration/events.ts test/orchestration/events.test.ts
git commit -m "feat: add workflow event and I/O types"
```

---

### Task 5: Runner — happy path

**Files:**
- Create: `src/orchestration/run.ts`
- Test: `test/orchestration/run.test.ts`

**Interfaces:**
- Consumes: `parseArtifact` (Task 2), `WorkflowError` (Task 1), `WorkflowEvent`/`WorkflowInput`/`WorkflowResult` (Task 4), `WorkflowDescriptor` (Task 3), `Foundry`/`FoundryEvent`/`RunResult` (core)
- Produces: `runWorkflow(foundry, workflow, input): Promise<WorkflowResult>`, `streamWorkflow(foundry, workflow, input): AsyncIterable<WorkflowEvent>`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { streamWorkflow, runWorkflow } from "../../src/orchestration/run";
import { defineWorkflow } from "../../src/orchestration/workflow";
import { defineAgent } from "../../src/descriptors/agent";
import type { Foundry } from "../../src/runtime/foundry";
import type { FoundryEvent } from "../../src/runtime/events";

function completed(output: string): FoundryEvent[] {
  return [
    { type: "text.delta", text: output },
    { type: "run.completed", result: { runID: "r", sessionID: "ses", output, status: "completed" } },
  ];
}

function fakeFoundry(scripts: Record<string, FoundryEvent[]>) {
  const prompts: Record<string, string> = {};
  const agents = new Map(
    Object.keys(scripts).map((id) => [id, defineAgent({ id, description: "d", system: "s" })]),
  );
  const foundry: Foundry = {
    agents,
    run: async () => {
      throw new Error("not used");
    },
    stream: (agent, input) => {
      const id = String(agent);
      prompts[id] = input.prompt;
      const events = scripts[id] ?? [];
      return (async function* () {
        for (const event of events) yield event;
      })();
    },
    close: async () => {},
  };
  return { foundry, prompts };
}

describe("streamWorkflow", () => {
  it("runs steps in order and produces artifacts", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "do a" },
        { id: "b", agent: "agent-b", consumes: ["one"], produces: { name: "two" }, prompt: () => "do b" },
      ],
    });
    const { foundry } = fakeFoundry({ "agent-a": completed("A"), "agent-b": completed("B") });

    const types: string[] = [];
    let result;
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) {
      types.push(event.type);
      if (event.type === "workflow.completed") result = event.result;
    }

    expect(types).toEqual([
      "workflow.started",
      "step.started",
      "step.event",
      "step.event",
      "step.completed",
      "step.started",
      "step.event",
      "step.event",
      "step.completed",
      "workflow.completed",
    ]);
    expect(result?.status).toBe("completed");
    expect(result?.artifacts).toEqual({ one: "A", two: "B" });
    expect(result?.output).toBe("B");
  });

  it("passes consumed artifacts into the next step's prompt", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "do a" },
        {
          id: "b",
          agent: "agent-b",
          consumes: ["one"],
          produces: { name: "two" },
          prompt: ({ artifacts }) => `got:${String(artifacts.one)}`,
        },
      ],
    });
    const { foundry, prompts } = fakeFoundry({ "agent-a": completed("A"), "agent-b": completed("B") });

    await runWorkflow(foundry, workflow, { prompt: "go" });
    expect(prompts["agent-b"]).toBe("got:A");
  });

  it("resolves a declared output name and an array of names", async () => {
    const steps = [
      { id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" },
      { id: "b", agent: "agent-b", produces: { name: "two" }, prompt: () => "b" },
    ];
    const { foundry } = fakeFoundry({ "agent-a": completed("A"), "agent-b": completed("B") });

    const named = await runWorkflow(foundry, defineWorkflow({ id: "w", steps, output: "one" }), { prompt: "go" });
    expect(named.output).toBe("A");

    const multi = await runWorkflow(foundry, defineWorkflow({ id: "w", steps, output: ["one", "two"] }), { prompt: "go" });
    expect(multi.output).toEqual({ one: "A", two: "B" });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `mise run test test/orchestration/run.test.ts`
Expected: FAIL — cannot resolve `../../src/orchestration/run`.

- [ ] **Step 3: Implement `src/orchestration/run.ts`**

```ts
import { parseArtifact } from "./artifacts";
import { WorkflowError } from "./errors";
import type { WorkflowEvent, WorkflowInput, WorkflowResult } from "./events";
import type { WorkflowDescriptor } from "./workflow";
import type { Foundry } from "../runtime/foundry";
import type { RunResult } from "../runtime/events";

function newRunID(): string {
  return `wf_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

function resolveOutput(workflow: WorkflowDescriptor, artifacts: Record<string, unknown>): unknown {
  const last = workflow.steps[workflow.steps.length - 1];
  if (workflow.output === undefined) return artifacts[last.produces.name];
  if (Array.isArray(workflow.output)) {
    const out: Record<string, unknown> = {};
    for (const name of workflow.output) out[name] = artifacts[name];
    return out;
  }
  return artifacts[workflow.output];
}

export async function* streamWorkflow(
  foundry: Foundry,
  workflow: WorkflowDescriptor,
  input: WorkflowInput,
): AsyncIterable<WorkflowEvent> {
  const runID = newRunID();
  const artifacts: Record<string, unknown> = {};

  yield { type: "workflow.started", workflowID: workflow.id, runID };

  for (const step of workflow.steps) {
    if (!foundry.agents.has(step.agent)) {
      const error = new WorkflowError({
        code: "UNKNOWN_AGENT",
        message: `Workflow "${workflow.id}" step "${step.id}" references unknown agent "${step.agent}"`,
        stepID: step.id,
      });
      yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error };
      yield { type: "workflow.failed", workflowID: workflow.id, error };
      return;
    }

    yield { type: "step.started", workflowID: workflow.id, stepID: step.id, agentID: step.agent };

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
      yield { type: "step.event", workflowID: workflow.id, stepID: step.id, event };
      if (event.type === "run.completed") result = event.result;
      if (event.type === "run.failed") {
        const error = new WorkflowError({
          code: event.error.code,
          message: event.error.message,
          details: event.error.details,
          cause: event.error,
          stepID: step.id,
        });
        yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error };
        yield { type: "workflow.failed", workflowID: workflow.id, error };
        return;
      }
    }

    if (!result || result.status === "aborted") {
      yield {
        type: "workflow.completed",
        workflowID: workflow.id,
        result: { workflowID: workflow.id, status: "aborted", artifacts: { ...artifacts }, output: undefined },
      };
      return;
    }

    const parsed = parseArtifact(step.produces, result.output);
    if (!parsed.ok) {
      const error = new WorkflowError({
        code: "ARTIFACT_VALIDATION_FAILED",
        message: parsed.message,
        stepID: step.id,
      });
      yield { type: "step.failed", workflowID: workflow.id, stepID: step.id, error };
      yield { type: "workflow.failed", workflowID: workflow.id, error };
      return;
    }

    artifacts[step.produces.name] = parsed.value;
    yield {
      type: "step.completed",
      workflowID: workflow.id,
      stepID: step.id,
      artifact: { name: step.produces.name, value: parsed.value },
    };
  }

  yield {
    type: "workflow.completed",
    workflowID: workflow.id,
    result: {
      workflowID: workflow.id,
      status: "completed",
      artifacts: { ...artifacts },
      output: resolveOutput(workflow, artifacts),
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

- [ ] **Step 4: Run tests and typecheck**

Run: `mise run test test/orchestration/run.test.ts && mise run typecheck`
Expected: 3 tests PASS; no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/orchestration/run.ts test/orchestration/run.test.ts
git commit -m "feat: add workflow runner happy path"
```

---

### Task 6: Runner — failure & abort paths

**Files:**
- Modify: `src/orchestration/run.ts` (no change expected — these paths are already implemented in Task 5)
- Test: `test/orchestration/run.test.ts` (add cases)

**Interfaces:**
- Consumes: everything from Task 5
- Produces: (no new surface) — adds test coverage for failure/abort paths

> Note: Task 5's implementation already contains the failure/abort branches. This task adds their tests and, if a test reveals a defect, fixes `run.ts` minimally. If no fix is needed, `run.ts` is unchanged.

- [ ] **Step 1: Add the failing tests**

Add `import { z } from "zod";` and `import { FoundryError } from "../../src/runtime/errors";` to the top of `test/orchestration/run.test.ts` (alongside the existing imports). Then append a new describe block, reusing the `completed` and `fakeFoundry` helpers already defined in the file:

```ts
describe("streamWorkflow failures and abort", () => {
  it("fails fast with UNKNOWN_AGENT when a step references a missing agent", async () => {
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "missing", produces: { name: "one" }, prompt: () => "a" }],
    });
    const { foundry } = fakeFoundry({});
    await expect(runWorkflow(foundry, workflow, { prompt: "go" })).rejects.toMatchObject({ code: "UNKNOWN_AGENT" });
  });

  it("propagates an agent run failure as a WorkflowError with the step id", async () => {
    const failure = {
      type: "run.failed",
      error: new FoundryError({ code: "RUN_FAILED", message: "agent blew up" }),
    } as const;
    const { foundry } = fakeFoundry({ "agent-a": [failure as never] });
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" }],
    });

    const events = [];
    for await (const event of streamWorkflow(foundry, workflow, { prompt: "go" })) events.push(event);

    const failed = events.find((e) => e.type === "step.failed");
    expect(failed?.type === "step.failed" && failed.error.code).toBe("RUN_FAILED");
    expect(failed?.type === "step.failed" && failed.error.stepID).toBe("a");
    expect(failed?.type === "step.failed" && failed.error.message).toBe("agent blew up");
  });

  it("fails with ARTIFACT_VALIDATION_FAILED when structured output is invalid", async () => {
    const { foundry } = fakeFoundry({ "agent-a": completed("not json") });
    const workflow = defineWorkflow({
      id: "w",
      steps: [
        { id: "a", agent: "agent-a", produces: { name: "plan", schema: z.object({ title: z.string() }) }, prompt: () => "a" },
      ],
    });
    await expect(runWorkflow(foundry, workflow, { prompt: "go" })).rejects.toMatchObject({
      code: "ARTIFACT_VALIDATION_FAILED",
    });
  });

  it("reports aborted status when the run is aborted", async () => {
    const aborted = [
      { type: "text.delta", text: "partial" },
      { type: "run.completed", result: { runID: "r", sessionID: "ses", output: "partial", status: "aborted" } },
    ] as never;
    const { foundry } = fakeFoundry({ "agent-a": aborted });
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" }],
    });
    const result = await runWorkflow(foundry, workflow, { prompt: "go" });
    expect(result.status).toBe("aborted");
  });
});
```

Also add `import { z } from "zod";` and `import { FoundryError } from "../../src/runtime/errors";` to the top of the file (alongside the existing imports).

- [ ] **Step 2: Run tests**

Run: `mise run test test/orchestration/run.test.ts`
Expected: all cases PASS (7 total). If any fail, fix `run.ts` minimally and re-run.

- [ ] **Step 3: Run full suite and typecheck**

Run: `mise run test && mise run typecheck`
Expected: full suite PASS; no type errors.

- [ ] **Step 4: Commit**

```bash
git add test/orchestration/run.test.ts src/orchestration/run.ts
git commit -m "test: cover workflow failure and abort paths"
```

---

### Task 7: Public API barrel & guards

**Files:**
- Create: `src/orchestration/index.ts`
- Modify: `src/index.ts`
- Test: `test/index.test.ts`

**Interfaces:**
- Consumes: all orchestration modules
- Produces: the public `defineWorkflow`, `runWorkflow`, `streamWorkflow`, `WorkflowError`, and the workflow types

- [ ] **Step 1: Extend the public-API test**

In `test/index.test.ts`, add `"defineWorkflow"`, `"runWorkflow"`, `"streamWorkflow"` to the "exposes the core functions" list, and add `"parseArtifact"` to the "does not expose internal helpers" list.

- [ ] **Step 2: Run test to verify it fails**

Run: `mise run test test/index.test.ts`
Expected: FAIL — `defineWorkflow` etc. are undefined.

- [ ] **Step 3: Create `src/orchestration/index.ts`**

```ts
export * from "./artifacts";
export * from "./errors";
export * from "./events";
export * from "./workflow";
export * from "./run";
```

- [ ] **Step 4: Add orchestration exports to `src/index.ts`**

Append to `src/index.ts`:

```ts
export {
  defineWorkflow,
  type WorkflowDescriptor,
  type StepDescriptor,
  type StepPromptContext,
} from "./orchestration/workflow";
export { runWorkflow, streamWorkflow } from "./orchestration/run";
export { WorkflowError } from "./orchestration/errors";
export type { WorkflowInput, WorkflowResult, WorkflowEvent } from "./orchestration/events";
export type { ArtifactSpec } from "./orchestration/artifacts";
```

- [ ] **Step 5: Run tests and typecheck**

Run: `mise run test && mise run typecheck`
Expected: full suite PASS; no type errors.

- [ ] **Step 6: Verify the build has no `@opencode` reference from orchestration**

Run: `mise run build` and then `grep -c "@opencode" dist/index.d.ts`
Expected: build succeeds; count is 0.

- [ ] **Step 7: Commit**

```bash
git add src/orchestration/index.ts src/index.ts test/index.test.ts
git commit -m "feat: export the orchestration public API"
```

---

### Task 8: Integration test (opt-in)

**Files:**
- Create: `test/integration/workflow.test.ts`

**Interfaces:**
- Consumes: `createFoundry` (core), `defineAgent`, `defineWorkflow`, `runWorkflow`, and `integrationEnabled`/`resolveOpenRouterKey` (`test/integration/env.ts`)
- Produces: a multi-step workflow test run through the real embedded host

- [ ] **Step 1: Write the test**

```ts
import { describe, expect, it } from "vitest";
import { defineAgent } from "../../src/descriptors/agent";
import { createFoundry, type Foundry } from "../../src/runtime/foundry";
import { defineWorkflow } from "../../src/orchestration/workflow";
import { runWorkflow } from "../../src/orchestration/run";
import { integrationEnabled } from "./env";

const enabled = integrationEnabled();
const describeIntegration = enabled ? describe : describe.skip;

const MODEL = "deepseek/deepseek-v4.1-flash";

const modelPolicy = {
  tiers: {
    fast: { providerID: "openrouter", modelID: MODEL },
    balanced: { providerID: "openrouter", modelID: MODEL },
    powerful: { providerID: "openrouter", modelID: MODEL },
  },
  defaultTier: "balanced" as const,
};

async function withFoundry(run: (foundry: Foundry) => Promise<void>): Promise<void> {
  const agents = [
    defineAgent({ id: "producer", description: "Produces a word", system: "Reply with a single lowercase English word." }),
    defineAgent({
      id: "transformer",
      description: "Uppercases a word",
      system: "Reply with the input word converted to uppercase, and nothing else.",
    }),
  ];
  const foundry = await createFoundry({ modelPolicy, agents });
  try {
    await run(foundry);
  } finally {
    await foundry.close();
  }
}

describeIntegration("workflow (integration)", () => {
  it("runs a two-step workflow, passing an artifact between steps", async () => {
    const workflow = defineWorkflow({
      id: "produce-transform",
      steps: [
        { id: "produce", agent: "producer", produces: { name: "word" }, prompt: ({ input }) => input.prompt },
        {
          id: "transform",
          agent: "transformer",
          consumes: ["word"],
          produces: { name: "upper" },
          prompt: ({ artifacts }) => `Convert this word to uppercase: ${String(artifacts.word)}`,
        },
      ],
    });

    await withFoundry(async (foundry) => {
      const result = await runWorkflow(foundry, workflow, { prompt: "Reply with the word: hello" });
      expect(result.status).toBe("completed");
      expect(typeof result.artifacts.word).toBe("string");
      expect(result.output).toBe(result.artifacts.upper);
      expect(String(result.artifacts.upper)).toContain("HELLO");
    });
  });
});
```

- [ ] **Step 2: Run the opt-in integration test**

Run: `FOUNDRY_INTEGRATION=1 mise exec -- pnpm exec vitest run --config vitest.integration.config.ts test/integration/workflow.test.ts`
Expected: 1 test PASS (hits the real model). If the model wraps output in prose, adjust the agents' system prompts to be stricter and re-run.

- [ ] **Step 3: Confirm it skips without the flag**

Run: `mise exec -- pnpm exec vitest run --config vitest.integration.config.ts test/integration/workflow.test.ts`
Expected: 1 skipped.

- [ ] **Step 4: Commit**

```bash
git add test/integration/workflow.test.ts
git commit -m "test: add opt-in orchestration integration test"
```

---

## Self-Review

**Spec coverage:**
- Data model (§4) → Tasks 1–4.
- Execution flow incl. abort (§5) → Tasks 5–6.
- Module structure & public API (§6) → Tasks 1–5, 7.
- Testing strategy (§7) → unit tests (Tasks 1–6) + integration (Task 8).
- Error model / `ARTIFACT_VALIDATION_FAILED` (§4.4) → Task 1.
- Open questions (§8): structured-output limitation is exercised by Task 6's invalid-JSON case; parameter threading is covered by Task 5 passing `directory`/`files`/`signal` through.

**Placeholder scan:** No TBD/TODO; Task 6 intentionally notes `run.ts` may be unchanged (its branches exist from Task 5) — that is a concrete, verifiable outcome, not a vague instruction.

**Type consistency:** `ArtifactSpec`, `parseArtifact`, `WorkflowError`/`stepID`, `WorkflowInput`/`WorkflowResult`/`WorkflowEvent`, `StepDescriptor`/`WorkflowDescriptor`, `runWorkflow`/`streamWorkflow` are defined once and referenced consistently. `Foundry`/`FoundryEvent`/`RunResult`/`Attachment` come from the core and are used with their existing signatures.
