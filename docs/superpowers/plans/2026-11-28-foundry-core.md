# Foundry Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `@foundry/core` — a TypeScript library of pure, provider-agnostic primitives (`defineAgent`, `defineTool`, `defineModelPolicy`, `loadAgents`, `createFoundry`) that define and run LLM agents on top of the OpenCode SDK.

**Architecture:** Pure descriptor/config/loader layers (no SDK imports) feed a single OpenCode bridging plugin and a thin `Foundry` runtime handle. Only `src/bridge/` and `src/runtime/` may import `@opencode/*`. Descriptors are plain data validated with Zod; markdown agents load into the exact same `AgentDescriptor`.

**Tech Stack:** TypeScript (strict, ESM), Node ≥ 24, Zod v4, Vitest, tsup, pnpm, `yaml`, `@opencode/sdk`.

## Global Constraints

- Node ≥ 24; ESM only (`"type": "module"` in `package.json`). (The OpenCode SDK transitively uses explicit resource management, `await using`.)
- TypeScript `strict: true`, `target: "ES2022"`, `moduleResolution: "Bundler"`.
- Zod major version **4** (`zod@^4`). Use v4 idioms: `z.strictObject`, `z.record(z.string(), z.unknown())`, `z.toJSONSchema`.
- Only `src/bridge/**` and `src/runtime/**` may import `@opencode/*`. `src/descriptors/**`, `src/config/**`, `src/loader/**`, `src/types.ts` must stay pure.
- No code comments in source files.
- Package name (until renamed): `@foundry/core`. Version starts at `0.0.0`.
- Tests live under `test/` mirroring `src/`; run with `mise run test` (== `vitest run`).
- Tool versions pinned via **mise** (`mise.toml`); run tasks with `mise run <task>` where tasks are `install`, `test`, `typecheck`, `build`. `mise run test <path>` runs vitest against `<path>`.
- Every task ends with a commit.

---

## File Structure

```
mise.toml
package.json
tsconfig.json
tsup.config.ts
vitest.config.ts
src/
  index.ts                     public API barrel
  types.ts                     Json, JSONSchema (pure)
  descriptors/
    permission.ts              PermissionRule + schema
    model.ts                   ModelRef, ModelTier, ModelPolicy, defineModelPolicy, resolveModel
    agent.ts                   AgentDescriptor + schema + defineAgent
    tool.ts                    ToolDescriptor, ToolResult, ToolContext + defineTool
    index.ts                   re-exports
  config/
    config.ts                  RuntimeOptions, AgentsConfig, FoundryConfig, defineConfig
    index.ts
  loader/
    frontmatter.ts             parseFrontmatter
    loadAgents.ts              parseAgentFile, loadAgents
    index.ts
  bridge/
    plan.ts                    BridgePlan, buildBridgePlan (pure)
    plugin.ts                  createBridgePlugin (OpenCode seam)
    index.ts
  runtime/
    errors.ts                  FoundryError, codes, fromZodError, normalizeError
    events.ts                  FoundryEvent, translateRawEvent
    runtime.ts                 Runtime abstraction (embedded/client)
    foundry.ts                 createFoundry, Foundry handle, run/stream/close
    index.ts
test/
  index.test.ts
  runtime/errors.test.ts
  descriptors/agent.test.ts
  descriptors/tool.test.ts
  descriptors/model.test.ts
  config/config.test.ts
  loader/loadAgents.test.ts
  bridge/plan.test.ts
  bridge/plugin.test.ts
  runtime/events.test.ts
  runtime/foundry.test.ts
```

Shared signatures used across tasks (defined in the task that produces them; repeated here for reference):

```ts
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JSONSchema = Record<string, unknown>;
type ModelTier = "fast" | "balanced" | "powerful";
type ModelRef = { tier: ModelTier } | { providerID: string; modelID: string };
interface ConcreteModel { providerID: string; modelID: string }
interface ModelPolicy { tiers: Record<ModelTier, ConcreteModel>; defaultTier: ModelTier }
interface PermissionRule { action: string; resource: string; effect: "allow" | "deny" | "ask" }
interface AgentDescriptor { id; description; system; name?; model?; tools?; permissions?; mode?; temperature?; maxTokens?; metadata? }
interface ToolDescriptor { name; description; input: JSONSchema; execute(input, ctx): Promise<ToolResult>; namespace? }
interface ToolResult { content: string; isError?: boolean }
interface ToolContext { signal: AbortSignal; progress(status: string): Promise<void> }
type RuntimeOptions = { mode: "embedded" } | { mode: "client"; baseURL: string; headers?: Record<string,string> };
interface RunInput { prompt: string; directory?: string; files?: Attachment[]; sessionID?: string; signal?: AbortSignal }
interface RunResult { runID: string; sessionID: string; output: string; status: "completed"|"aborted"|"failed"; usage?; error? }
type FoundryEvent = <union defined in Task 9>
resolveModel(ref: ModelRef | undefined, policy: ModelPolicy): ConcreteModel
```

---

### Task 1: Project scaffolding & toolchain

**Files:**
- Create: `mise.toml`, `package.json`, `tsconfig.json`, `tsup.config.ts`, `vitest.config.ts`
- Create: `src/index.ts`
- Test: `test/index.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces: `VERSION: string` exported from `src/index.ts`

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "@foundry/core",
  "version": "0.0.0",
  "description": "Fundamental primitives for defining and running LLM agents on the OpenCode SDK",
  "type": "module",
  "license": "MIT",
  "engines": { "node": ">=20" },
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "files": ["dist"],
  "scripts": {
    "build": "tsup",
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "yaml": "^2.5.0",
    "zod": "^4.0.0"
  },
  "peerDependencies": {
    "@opencode/sdk": "*"
  },
  "devDependencies": {
    "@opencode/client": "latest",
    "@opencode/sdk": "latest",
    "tsup": "^8.0.0",
    "typescript": "^5.5.0",
    "vitest": "^2.0.0"
  }
}
```

- [ ] **Step 2: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2022"],
    "strict": true,
    "declaration": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "resolveJsonModule": true,
    "outDir": "dist",
    "rootDir": "."
  },
  "include": ["src", "test"]
}
```

- [ ] **Step 3: Create `tsup.config.ts`, `vitest.config.ts`, and `mise.toml`**

```ts
import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  dts: true,
  clean: true,
  sourcemap: true,
});
```

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
```

```toml
[tools]
node = "22"
pnpm = "9"

[tasks.install]
run = "pnpm install"

[tasks.test]
run = "pnpm exec vitest run"

[tasks.typecheck]
run = "pnpm exec tsc --noEmit"

[tasks.build]
run = "pnpm exec tsup"
```

- [ ] **Step 4: Create `src/index.ts`**

```ts
export const VERSION = "0.0.0";
```

- [ ] **Step 5: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/index";

describe("package", () => {
  it("exposes a version string", () => {
    expect(VERSION).toBeTypeOf("string");
  });
});
```

- [ ] **Step 6: Install deps and run the test**

Run: `mise install && mise run install && mise run test`
Expected: 1 test passes. Then run `mise run typecheck` → no errors.

- [ ] **Step 7: Commit**

```bash
git add mise.toml package.json tsconfig.json tsup.config.ts vitest.config.ts src/index.ts test/index.test.ts pnpm-lock.yaml
git commit -m "chore: scaffold @foundry/core package and toolchain"
```

---

### Task 2: FoundryError & error normalization

**Files:**
- Create: `src/types.ts`, `src/runtime/errors.ts`
- Test: `test/runtime/errors.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `type Json` (from `src/types.ts`)
  - `type FoundryErrorCode`
  - `class FoundryError` with `code`, `details?`, `retryable`
  - `isFoundryError(e): e is FoundryError`
  - `fromZodError(error: ZodError, code, message?): FoundryError`
  - `normalizeError(e: unknown, code, message?): FoundryError`

- [ ] **Step 1: Create `src/types.ts`**

```ts
export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

export type JSONSchema = Record<string, unknown>;
```

- [ ] **Step 2: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  FoundryError,
  fromZodError,
  isFoundryError,
  normalizeError,
} from "../../src/runtime/errors";

describe("FoundryError", () => {
  it("carries code, retryable default false, and name", () => {
    const err = new FoundryError({ code: "RUN_FAILED", message: "boom" });
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe("RUN_FAILED");
    expect(err.retryable).toBe(false);
    expect(err.name).toBe("FoundryError");
  });

  it("isFoundryError narrows correctly", () => {
    expect(isFoundryError(new FoundryError({ code: "ABORTED", message: "x" }))).toBe(true);
    expect(isFoundryError(new Error("x"))).toBe(false);
  });

  it("fromZodError maps issues into details", () => {
    const schema = z.strictObject({ a: z.string() });
    const parsed = schema.safeParse({ a: 1 });
    if (parsed.success) throw new Error("expected failure");
    const err = fromZodError(parsed.error, "INVALID_DESCRIPTOR", "bad agent");
    expect(err.code).toBe("INVALID_DESCRIPTOR");
    expect(err.message).toBe("bad agent");
    expect(Array.isArray((err.details as { issues: unknown[] }).issues)).toBe(true);
  });

  it("normalizeError passes through FoundryError and wraps others", () => {
    const original = new FoundryError({ code: "RUN_FAILED", message: "keep" });
    expect(normalizeError(original, "RUN_FAILED")).toBe(original);

    const wrapped = normalizeError(new Error("raw"), "RUNTIME_BOOT_FAILED", "boot failed");
    expect(wrapped.code).toBe("RUNTIME_BOOT_FAILED");
    expect(wrapped.message).toBe("boot failed");
    expect(wrapped.cause).toBeInstanceOf(Error);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `mise run test test/runtime/errors.test.ts`
Expected: FAIL — cannot resolve `../../src/runtime/errors`.

- [ ] **Step 4: Implement `src/runtime/errors.ts`**

```ts
import type { ZodError } from "zod";
import type { Json } from "../types";

export type FoundryErrorCode =
  | "INVALID_DESCRIPTOR"
  | "UNKNOWN_AGENT"
  | "UNKNOWN_TOOL"
  | "MODEL_RESOLUTION_FAILED"
  | "RUNTIME_BOOT_FAILED"
  | "RUN_FAILED"
  | "ABORTED";

export interface FoundryErrorOptions {
  code: FoundryErrorCode;
  message: string;
  details?: Json;
  retryable?: boolean;
  cause?: unknown;
}

export class FoundryError extends Error {
  readonly code: FoundryErrorCode;
  readonly details?: Json;
  readonly retryable: boolean;

  constructor(options: FoundryErrorOptions) {
    super(options.message);
    this.name = "FoundryError";
    this.code = options.code;
    this.details = options.details;
    this.retryable = options.retryable ?? false;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

export function isFoundryError(value: unknown): value is FoundryError {
  return value instanceof FoundryError;
}

export function fromZodError(
  error: ZodError,
  code: FoundryErrorCode,
  message?: string,
): FoundryError {
  return new FoundryError({
    code,
    message: message ?? "Invalid input",
    details: {
      issues: error.issues.map((issue) => ({
        path: issue.path.map(String),
        message: issue.message,
      })),
    },
  });
}

export function normalizeError(
  value: unknown,
  code: FoundryErrorCode,
  message?: string,
): FoundryError {
  if (isFoundryError(value)) return value;
  if (value instanceof Error) {
    return new FoundryError({ code, message: message ?? value.message, cause: value });
  }
  return new FoundryError({ code, message: message ?? String(value), cause: value });
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `mise run test test/runtime/errors.test.ts`
Expected: 4 tests PASS.

- [ ] **Step 6: Commit**

```bash
git add src/types.ts src/runtime/errors.ts test/runtime/errors.test.ts
git commit -m "feat: add FoundryError and error normalization"
```

---

### Task 3: Permission, model & agent descriptors

**Files:**
- Create: `src/descriptors/permission.ts`, `src/descriptors/model.ts`, `src/descriptors/agent.ts`, `src/descriptors/index.ts`
- Test: `test/descriptors/agent.test.ts`, `test/descriptors/model.test.ts`

**Interfaces:**
- Consumes: `fromZodError`, `FoundryError` (Task 2); `Json` (Task 2)
- Produces:
  - `permissionRuleSchema`, `type PermissionRule`
  - `modelTierSchema`, `type ModelTier`, `modelRefSchema`, `type ModelRef`, `type ConcreteModel`, `modelPolicySchema`, `type ModelPolicy`, `defineModelPolicy(input): ModelPolicy`, `resolveModel(ref, policy): ConcreteModel`
  - `agentDescriptorSchema`, `type AgentDescriptor`, `defineAgent(input): AgentDescriptor`

- [ ] **Step 1: Create `src/descriptors/permission.ts`**

```ts
import { z } from "zod";

export const permissionRuleSchema = z.strictObject({
  action: z.string().min(1),
  resource: z.string().min(1),
  effect: z.enum(["allow", "deny", "ask"]),
});

export type PermissionRule = z.infer<typeof permissionRuleSchema>;
```

- [ ] **Step 2: Write the failing model test**

```ts
import { describe, expect, it } from "vitest";
import {
  defineModelPolicy,
  resolveModel,
  type ModelPolicy,
} from "../../src/descriptors/model";

const policy: ModelPolicy = {
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "big" },
  },
  defaultTier: "balanced",
};

describe("resolveModel", () => {
  it("returns the default tier when ref is undefined", () => {
    expect(resolveModel(undefined, policy)).toEqual(policy.tiers.balanced);
  });

  it("resolves a tier ref", () => {
    expect(resolveModel({ tier: "fast" }, policy)).toEqual(policy.tiers.fast);
  });

  it("passes through an explicit ref", () => {
    expect(resolveModel({ providerID: "openai", modelID: "gpt-4o" }, policy)).toEqual({
      providerID: "openai",
      modelID: "gpt-4o",
    });
  });
});

describe("defineModelPolicy", () => {
  it("accepts a valid policy", () => {
    expect(defineModelPolicy(policy)).toEqual(policy);
  });

  it("throws INVALID_DESCRIPTOR on a bad tier key", () => {
    expect(() =>
      defineModelPolicy({ tiers: { fast: { providerID: "a", modelID: "b" } }, defaultTier: "fast" }),
    ).toThrowError(/Invalid/);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `mise run test test/descriptors/model.test.ts`
Expected: FAIL — cannot resolve `../../src/descriptors/model`.

- [ ] **Step 4: Implement `src/descriptors/model.ts`**

```ts
import { z } from "zod";
import { fromZodError } from "../runtime/errors";

export const modelTierSchema = z.enum(["fast", "balanced", "powerful"]);
export type ModelTier = z.infer<typeof modelTierSchema>;

export const modelRefSchema = z.union([
  z.strictObject({ tier: modelTierSchema }),
  z.strictObject({ providerID: z.string().min(1), modelID: z.string().min(1) }),
]);
export type ModelRef = z.infer<typeof modelRefSchema>;

const concreteModelSchema = z.strictObject({
  providerID: z.string().min(1),
  modelID: z.string().min(1),
});
export type ConcreteModel = z.infer<typeof concreteModelSchema>;

export const modelPolicySchema = z.strictObject({
  tiers: z.strictObject({
    fast: concreteModelSchema,
    balanced: concreteModelSchema,
    powerful: concreteModelSchema,
  }),
  defaultTier: modelTierSchema,
});
export type ModelPolicy = z.infer<typeof modelPolicySchema>;

export function defineModelPolicy(input: unknown): ModelPolicy {
  const result = modelPolicySchema.safeParse(input);
  if (!result.success) {
    throw fromZodError(result.error, "INVALID_DESCRIPTOR", "Invalid model policy");
  }
  return result.data;
}

export function resolveModel(
  ref: ModelRef | undefined,
  policy: ModelPolicy,
): ConcreteModel {
  if (!ref) return policy.tiers[policy.defaultTier];
  if ("tier" in ref) return policy.tiers[ref.tier];
  return { providerID: ref.providerID, modelID: ref.modelID };
}
```

- [ ] **Step 5: Write the failing agent test**

```ts
import { describe, expect, it } from "vitest";
import { defineAgent } from "../../src/descriptors/agent";
import { FoundryError } from "../../src/runtime/errors";

const valid = {
  id: "architect",
  description: "Turns an idea into a design plan",
  system: "You are the Architect.",
  model: { tier: "powerful" as const },
  tools: ["read", "grep"],
  mode: "primary" as const,
};

describe("defineAgent", () => {
  it("returns the descriptor for valid input", () => {
    expect(defineAgent(valid)).toEqual(valid);
  });

  it("rejects an invalid id with INVALID_DESCRIPTOR", () => {
    try {
      defineAgent({ ...valid, id: "Architect XYZ" });
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(FoundryError);
      expect((err as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("rejects unknown fields (strict)", () => {
    expect(() => defineAgent({ ...valid, extra: true })).toThrowError(/Invalid/);
  });
});
```

- [ ] **Step 6: Implement `src/descriptors/agent.ts`**

```ts
import { z } from "zod";
import { fromZodError } from "../runtime/errors";
import { modelRefSchema } from "./model";
import { permissionRuleSchema } from "./permission";

export const agentDescriptorSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  description: z.string().min(1),
  system: z.string().min(1),
  name: z.string().min(1).optional(),
  model: modelRefSchema.optional(),
  tools: z.array(z.string().min(1)).optional(),
  permissions: z.array(permissionRuleSchema).optional(),
  mode: z.enum(["primary", "subagent"]).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type AgentDescriptor = z.infer<typeof agentDescriptorSchema>;

export function defineAgent(input: unknown): AgentDescriptor {
  const result = agentDescriptorSchema.safeParse(input);
  if (!result.success) {
    throw fromZodError(result.error, "INVALID_DESCRIPTOR", "Invalid agent descriptor");
  }
  return result.data;
}
```

- [ ] **Step 7: Create `src/descriptors/index.ts`**

```ts
export * from "./permission";
export * from "./model";
export * from "./agent";
```

- [ ] **Step 8: Run tests and typecheck**

Run: `mise run test test/descriptors && mise run typecheck`
Expected: all descriptor tests PASS, no type errors.

- [ ] **Step 9: Commit**

```bash
git add src/descriptors test/descriptors
git commit -m "feat: add permission, model, and agent descriptors"
```

---

### Task 4: Tool descriptor

**Files:**
- Create: `src/descriptors/tool.ts`
- Modify: `src/descriptors/index.ts`
- Test: `test/descriptors/tool.test.ts`

**Interfaces:**
- Consumes: `fromZodError`, `FoundryError` (Task 2); `JSONSchema` (Task 2)
- Produces: `type ToolResult`, `type ToolContext`, `type ToolDescriptor`, `defineTool(input): ToolDescriptor`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { defineTool } from "../../src/descriptors/tool";
import { FoundryError } from "../../src/runtime/errors";

const valid = {
  name: "security_scan",
  description: "Scan a path for issues",
  input: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  execute: async (input: { path: string }) => ({ content: `scanned ${input.path}` }),
};

describe("defineTool", () => {
  it("returns the descriptor for valid input", () => {
    const tool = defineTool(valid);
    expect(tool.name).toBe("security_scan");
  });

  it("rejects a non-function execute", () => {
    try {
      defineTool({ ...valid, execute: 123 as unknown as typeof valid.execute });
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(FoundryError);
      expect((err as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    }
  });

  it("rejects an invalid name", () => {
    expect(() => defineTool({ ...valid, name: "bad name!" })).toThrowError(/Invalid/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `mise run test test/descriptors/tool.test.ts`
Expected: FAIL — cannot resolve `../../src/descriptors/tool`.

- [ ] **Step 3: Implement `src/descriptors/tool.ts`**

```ts
import { z } from "zod";
import type { JSONSchema } from "../types";
import { fromZodError } from "../runtime/errors";

export interface ToolResult {
  content: string;
  isError?: boolean;
}

export interface ToolContext {
  signal: AbortSignal;
  progress(status: string): Promise<void>;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  input: JSONSchema;
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
  namespace?: string;
}

const toolDescriptorSchema = z.strictObject({
  name: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  description: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
  execute: z.custom<(...args: never[]) => unknown>(
    (value) => typeof value === "function",
    { message: "execute must be a function" },
  ),
  namespace: z.string().regex(/^[a-zA-Z0-9_-]+$/).optional(),
});

export function defineTool(input: ToolDescriptor): ToolDescriptor {
  const result = toolDescriptorSchema.safeParse(input);
  if (!result.success) {
    throw fromZodError(result.error, "INVALID_DESCRIPTOR", "Invalid tool descriptor");
  }
  return result.data as ToolDescriptor;
}
```

- [ ] **Step 4: Update `src/descriptors/index.ts`**

```ts
export * from "./permission";
export * from "./model";
export * from "./agent";
export * from "./tool";
```

- [ ] **Step 5: Run tests and typecheck**

Run: `mise run test test/descriptors/tool.test.ts && mise run typecheck`
Expected: tests PASS, no type errors.

- [ ] **Step 6: Commit**

```bash
git add src/descriptors/tool.ts src/descriptors/index.ts test/descriptors/tool.test.ts
git commit -m "feat: add tool descriptor"
```

---

### Task 5: Config module

**Files:**
- Create: `src/config/config.ts`, `src/config/index.ts`
- Test: `test/config/config.test.ts`

**Interfaces:**
- Consumes: `AgentDescriptor` (Task 3), `ToolDescriptor` (Task 4), `ModelPolicy` (Task 3)
- Produces: `type RuntimeOptions`, `type AgentsConfig`, `interface FoundryConfig`, `defineConfig(config): FoundryConfig`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { defineConfig } from "../../src/config/config";
import { defineAgent } from "../../src/descriptors/agent";

const policy = {
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "big" },
  },
  defaultTier: "balanced" as const,
};

describe("defineConfig", () => {
  it("returns the config unchanged", () => {
    const config = defineConfig({ modelPolicy: policy, agents: "./agents", runtime: { mode: "embedded" } });
    expect(config.modelPolicy).toBe(policy);
    expect(config.agents).toBe("./agents");
  });

  it("accepts an array of agents", () => {
    const agents = [defineAgent({ id: "a", description: "d", system: "s" })];
    expect(defineConfig({ modelPolicy: policy, agents }).agents).toEqual(agents);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `mise run test test/config/config.test.ts`
Expected: FAIL — cannot resolve `../../src/config/config`.

- [ ] **Step 3: Implement `src/config/config.ts`**

```ts
import type { AgentDescriptor } from "../descriptors/agent";
import type { ModelPolicy } from "../descriptors/model";
import type { ToolDescriptor } from "../descriptors/tool";

export type RuntimeOptions =
  | { mode: "embedded" }
  | { mode: "client"; baseURL: string; headers?: Record<string, string> };

export type AgentsConfig = AgentDescriptor[] | string;

export interface FoundryConfig {
  modelPolicy: ModelPolicy;
  agents?: AgentsConfig;
  tools?: ToolDescriptor[];
  runtime?: RuntimeOptions;
}

export function defineConfig(config: FoundryConfig): FoundryConfig {
  return config;
}
```

- [ ] **Step 4: Create `src/config/index.ts`**

```ts
export * from "./config";
```

- [ ] **Step 5: Run test and typecheck**

Run: `mise run test test/config/config.test.ts && mise run typecheck`
Expected: tests PASS, no type errors.

- [ ] **Step 6: Commit**

```bash
git add src/config test/config
git commit -m "feat: add foundry config"
```

---

### Task 6: Markdown agent loader

**Files:**
- Create: `src/loader/frontmatter.ts`, `src/loader/loadAgents.ts`, `src/loader/index.ts`
- Test: `test/loader/loadAgents.test.ts`

**Interfaces:**
- Consumes: `defineAgent`, `AgentDescriptor` (Task 3)
- Produces:
  - `parseFrontmatter(raw: string): { data: Record<string, unknown>; content: string }`
  - `parseAgentFile(raw: string, source?: string): AgentDescriptor`
  - `loadAgents(dir: string): Promise<AgentDescriptor[]>`

- [ ] **Step 1: Write the failing test**

```ts
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseFrontmatter } from "../../src/loader/frontmatter";
import { loadAgents, parseAgentFile } from "../../src/loader/loadAgents";

const agentFile = `---
id: architect
description: Turns an idea into a design plan
model: { tier: powerful }
tools: [read, grep]
mode: primary
---

You are the Architect.
`;

describe("parseFrontmatter", () => {
  it("splits YAML frontmatter from the body", () => {
    const { data, content } = parseFrontmatter(agentFile);
    expect(data.id).toBe("architect");
    expect(data.tools).toEqual(["read", "grep"]);
    expect(content.trim()).toBe("You are the Architect.");
  });

  it("returns empty data when there is no frontmatter", () => {
    const { data, content } = parseFrontmatter("just body");
    expect(data).toEqual({});
    expect(content).toBe("just body");
  });
});

describe("parseAgentFile", () => {
  it("produces an AgentDescriptor with system from the body", () => {
    const agent = parseAgentFile(agentFile);
    expect(agent.id).toBe("architect");
    expect(agent.system).toBe("You are the Architect.");
    expect(agent.model).toEqual({ tier: "powerful" });
  });
});

describe("loadAgents", () => {
  it("loads and sorts markdown agent files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "foundry-agents-"));
    await writeFile(join(dir, "b.md"), "---\nid: beta\ndescription: B\n---\nSystem B\n");
    await writeFile(join(dir, "a.md"), "---\nid: alpha\ndescription: A\n---\nSystem A\n");
    await writeFile(join(dir, "ignore.txt"), "not an agent");

    const agents = await loadAgents(dir);
    expect(agents.map((a) => a.id)).toEqual(["alpha", "beta"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `mise run test test/loader/loadAgents.test.ts`
Expected: FAIL — cannot resolve loader modules.

- [ ] **Step 3: Implement `src/loader/frontmatter.ts`**

```ts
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
```

- [ ] **Step 4: Implement `src/loader/loadAgents.ts`**

```ts
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { defineAgent, type AgentDescriptor } from "../descriptors/agent";
import { parseFrontmatter } from "./frontmatter";

export function parseAgentFile(raw: string, source?: string): AgentDescriptor {
  const { data, content } = parseFrontmatter(raw);
  try {
    return defineAgent({ ...data, system: content.trim() });
  } catch (error) {
    const label = source ? ` (${source})` : "";
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse agent${label}: ${message}`);
  }
}

export async function loadAgents(dir: string): Promise<AgentDescriptor[]> {
  const entries = await readdir(dir);
  const files = entries.filter((name) => name.endsWith(".md")).sort();
  const agents: AgentDescriptor[] = [];
  for (const file of files) {
    const path = join(dir, file);
    const raw = await readFile(path, "utf8");
    agents.push(parseAgentFile(raw, path));
  }
  return agents.sort((a, b) => a.id.localeCompare(b.id));
}
```

- [ ] **Step 5: Create `src/loader/index.ts`**

```ts
export * from "./frontmatter";
export * from "./loadAgents";
```

- [ ] **Step 6: Run tests and typecheck**

Run: `mise run test test/loader/loadAgents.test.ts && mise run typecheck`
Expected: tests PASS, no type errors.

- [ ] **Step 7: Commit**

```bash
git add src/loader test/loader
git commit -m "feat: add markdown agent loader"
```

---

### Task 7: Bridge plan (pure)

**Files:**
- Create: `src/bridge/plan.ts`, `src/bridge/index.ts`
- Test: `test/bridge/plan.test.ts`

**Interfaces:**
- Consumes: `AgentDescriptor` (Task 3), `ToolDescriptor` (Task 4), `ModelPolicy` (Task 3), `AgentsConfig`/`FoundryConfig` (Task 5), `FoundryError` (Task 2)
- Produces:
  - `interface BridgePlan { agents: AgentDescriptor[]; tools: ToolDescriptor[]; policy: ModelPolicy }`
  - `buildBridgePlan(config: FoundryConfig, agents: AgentDescriptor[]): BridgePlan`
  - `validateToolReferences(plan: BridgePlan): void`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { buildBridgePlan, validateToolReferences } from "../../src/bridge/plan";
import { defineAgent } from "../../src/descriptors/agent";
import { defineTool } from "../../src/descriptors/tool";
import { FoundryError } from "../../src/runtime/errors";

const policy = {
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "big" },
  },
  defaultTier: "balanced" as const,
};

const scan = defineTool({
  name: "security_scan",
  description: "scan",
  input: { type: "object" },
  execute: async () => ({ content: "ok" }),
});

describe("buildBridgePlan", () => {
  it("collects agents, tools and policy", () => {
    const agents = [defineAgent({ id: "a", description: "d", system: "s" })];
    const plan = buildBridgePlan({ modelPolicy: policy, agents, tools: [scan] }, agents);
    expect(plan.agents).toHaveLength(1);
    expect(plan.tools).toEqual([scan]);
    expect(plan.policy).toBe(policy);
  });
});

describe("validateToolReferences", () => {
  it("allows built-in tool names (pass-through)", () => {
    const plan = buildBridgePlan({ modelPolicy: policy }, [
      defineAgent({ id: "a", description: "d", system: "s", tools: ["read", "bash"] }),
    ]);
    expect(() => validateToolReferences(plan)).not.toThrow();
  });

  it("allows a reference to a registered custom tool by bare name", () => {
    const plan = buildBridgePlan({ modelPolicy: policy, tools: [scan] }, [
      defineAgent({ id: "a", description: "d", system: "s", tools: ["security_scan"] }),
    ]);
    expect(() => validateToolReferences(plan)).not.toThrow();
  });

  it("throws INVALID_DESCRIPTOR on duplicate custom tool names", () => {
    const plan = buildBridgePlan({ modelPolicy: policy, tools: [scan, scan] }, []);
    expect(() => validateToolReferences(plan)).toThrowError(FoundryError);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `mise run test test/bridge/plan.test.ts`
Expected: FAIL — cannot resolve `../../src/bridge/plan`.

- [ ] **Step 3: Implement `src/bridge/plan.ts`**

```ts
import type { FoundryConfig } from "../config/config";
import type { AgentDescriptor } from "../descriptors/agent";
import type { ModelPolicy } from "../descriptors/model";
import type { ToolDescriptor } from "../descriptors/tool";
import { FoundryError } from "../runtime/errors";

export interface BridgePlan {
  agents: AgentDescriptor[];
  tools: ToolDescriptor[];
  policy: ModelPolicy;
}

export function buildBridgePlan(
  config: FoundryConfig,
  agents: AgentDescriptor[],
): BridgePlan {
  return {
    agents,
    tools: config.tools ?? [],
    policy: config.modelPolicy,
  };
}

export function validateToolReferences(plan: BridgePlan): void {
  const seen = new Set<string>();
  for (const tool of plan.tools) {
    if (seen.has(tool.name)) {
      throw new FoundryError({
        code: "INVALID_DESCRIPTOR",
        message: `Duplicate custom tool name "${tool.name}"`,
      });
    }
    seen.add(tool.name);
  }
}
```

- [ ] **Step 4: Create `src/bridge/index.ts`**

```ts
export * from "./plan";
```

- [ ] **Step 5: Run tests and typecheck**

Run: `mise run test test/bridge/plan.test.ts && mise run typecheck`
Expected: tests PASS, no type errors.

- [ ] **Step 6: Commit**

```bash
git add src/bridge/plan.ts src/bridge/index.ts test/bridge/plan.test.ts
git commit -m "feat: add bridge plan builder and tool-reference validation"
```

---

### Task 8: Bridge plugin (OpenCode seam)

**Files:**
- Create: `src/bridge/plugin.ts`
- Modify: `src/bridge/index.ts`
- Test: `test/bridge/plugin.test.ts`

**Interfaces:**
- Consumes: `BridgePlan` (Task 7), `AgentDescriptor`, `ToolDescriptor`, `ModelPolicy`, `resolveModel` (Task 3)
- Produces:
  - `interface BridgeAgentEditor { update(id, cb): void; list(): unknown[]; default(id): void }`
  - `interface BridgeToolEditor { namespace(ns): void; add(tool): void; list(): unknown[] }`
  - `interface BridgeModelEditor { list(): unknown[]; default: { set(providerID, modelID): void } }`
  - `interface BridgeContextHookEvent { readonly agent: string; tools: Record<string, unknown> }`
  - `interface BridgeSessionHook { hook(name: "context", handler): Promise<unknown> }`
  - `interface BridgeContext { agent; tool; model; session: BridgeSessionHook }`
  - `createBridgePlugin(plan: BridgePlan): { id: string; setup(ctx: BridgeContext): Promise<void> }`

Note: the plugin object is a **structural subset** of what `@opencode/sdk` expects. The runtime (Task 10) passes it straight to `OpenCode.create({ plugins: [...] })`.

**Tool scoping:** OpenCode's `Agent.Info` has no `tools` field, so per-agent tool selection is enforced via the `context` request hook, whose event exposes `agent` and a mutable `tools` map. The bridge removes any tool not in the current agent's `tools[]` allowlist. An agent that omits `tools` is left unrestricted (all tools available).

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import {
  createBridgePlugin,
  type BridgeAgentEditor,
  type BridgeContext,
  type BridgeContextHookEvent,
  type BridgeModelEditor,
  type BridgeToolEditor,
} from "../../src/bridge/plugin";
import { buildBridgePlan } from "../../src/bridge/plan";
import { defineAgent } from "../../src/descriptors/agent";
import { defineTool } from "../../src/descriptors/tool";

const policy = {
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "big" },
  },
  defaultTier: "balanced" as const,
};

function fakeContext() {
  const agents: Record<string, unknown> = {};
  const tools: Array<{ name: string }> = [];
  let defaultModel: { providerID: string; modelID: string } | undefined;
  const contextHooks: Array<(event: BridgeContextHookEvent) => void> = [];

  const agentEditor: BridgeAgentEditor = {
    list: () => Object.values(agents),
    default: () => {},
    update: (id, update) => {
      const agent = (agents[id] ??= {});
      update(agent as never);
    },
  };
  const toolEditor: BridgeToolEditor = {
    list: () => tools,
    namespace: () => {},
    add: (tool) => {
      tools.push(tool as { name: string });
    },
  };
  const modelEditor: BridgeModelEditor = {
    list: () => [],
    default: {
      set: (providerID, modelID) => {
        defaultModel = { providerID, modelID };
      },
    },
  };

  const ctx: BridgeContext = {
    agent: { ...agentEditor, transform: async (cb) => cb(agentEditor) },
    tool: { ...toolEditor, transform: async (cb) => cb(toolEditor) },
    model: { ...modelEditor, transform: async (cb) => cb(modelEditor) },
    session: {
      hook: async (_name, handler) => {
        contextHooks.push(handler);
      },
    },
  };
  return {
    ctx,
    agents,
    tools,
    getDefaultModel: () => defaultModel,
    runContextHook: (event: BridgeContextHookEvent) => {
      for (const handler of contextHooks) handler(event);
    },
  };
}

describe("createBridgePlugin", () => {
  it("registers each agent as an OpenCode agent", async () => {
    const agents = [defineAgent({ id: "architect", description: "d", system: "S", tools: ["read"] })];
    const plan = buildBridgePlan({ modelPolicy: policy, agents }, agents);
    const { ctx, agents: registered } = fakeContext();

    await createBridgePlugin(plan).setup(ctx);

    const architect = registered.architect as { description: string; system: string };
    expect(architect.description).toBe("d");
    expect(architect.system).toBe("S");
    expect((registered.architect as { model: unknown }).model).toEqual({
      providerID: "anthropic",
      id: "claude-sonnet-4",
    });
  });

  it("registers custom tools", async () => {
    const scan = defineTool({
      name: "security_scan",
      description: "scan",
      input: { type: "object" },
      execute: async () => ({ content: "ok" }),
    });
    const plan = buildBridgePlan({ modelPolicy: policy, tools: [scan] }, []);
    const { ctx, tools } = fakeContext();

    await createBridgePlugin(plan).setup(ctx);
    expect(tools.map((t) => t.name)).toEqual(["security_scan"]);
  });

  it("sets the default model from the policy default tier", async () => {
    const plan = buildBridgePlan({ modelPolicy: policy }, []);
    const { ctx, getDefaultModel } = fakeContext();

    await createBridgePlugin(plan).setup(ctx);
    expect(getDefaultModel()).toEqual({ providerID: "anthropic", modelID: "claude-sonnet-4" });
  });

  it("scopes tools per agent via the context hook", async () => {
    const agents = [defineAgent({ id: "architect", description: "d", system: "S", tools: ["read"] })];
    const plan = buildBridgePlan({ modelPolicy: policy, agents }, agents);
    const { ctx, runContextHook } = fakeContext();

    await createBridgePlugin(plan).setup(ctx);

    const tools: Record<string, unknown> = { read: {}, bash: {} };
    runContextHook({ agent: "architect", tools });
    expect(Object.keys(tools)).toEqual(["read"]);
  });

  it("leaves tools unrestricted for agents without an allowlist", async () => {
    const agents = [defineAgent({ id: "free", description: "d", system: "S" })];
    const plan = buildBridgePlan({ modelPolicy: policy, agents }, agents);
    const { ctx, runContextHook } = fakeContext();

    await createBridgePlugin(plan).setup(ctx);

    const tools: Record<string, unknown> = { read: {}, bash: {} };
    runContextHook({ agent: "free", tools });
    expect(Object.keys(tools)).toEqual(["read", "bash"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `mise run test test/bridge/plugin.test.ts`
Expected: FAIL — cannot resolve `../../src/bridge/plugin`.

- [ ] **Step 3: Implement `src/bridge/plugin.ts`**

```ts
import type { AgentDescriptor } from "../descriptors/agent";
import type { ToolDescriptor } from "../descriptors/tool";
import { resolveModel } from "../descriptors/model";
import type { BridgePlan } from "./plan";

export interface BridgeAgentEditor {
  list(): unknown[];
  default(id: string | undefined): void;
  update(id: string, update: (agent: Record<string, unknown>) => void): void;
}

export interface BridgeToolEditor {
  list(): unknown[];
  namespace(ns: { name: string; description: string }): void;
  add(tool: Record<string, unknown>): void;
}

export interface BridgeModelEditor {
  list(): unknown[];
  default: { set(providerID: string, modelID: string): void };
}

export interface BridgeContextHookEvent {
  readonly agent: string;
  tools: Record<string, unknown>;
}

export interface BridgeSessionHook {
  hook(name: "context", handler: (event: BridgeContextHookEvent) => void): Promise<unknown>;
}

export interface BridgeContext {
  agent: { transform(cb: (editor: BridgeAgentEditor) => void): Promise<unknown> } & BridgeAgentEditor;
  tool: { transform(cb: (editor: BridgeToolEditor) => void): Promise<unknown> } & BridgeToolEditor;
  model: { transform(cb: (editor: BridgeModelEditor) => void): Promise<unknown> } & BridgeModelEditor;
  session: BridgeSessionHook;
}

export interface BridgePlugin {
  id: string;
  setup(ctx: BridgeContext): Promise<void>;
}

function toOpenCodeAgent(agent: AgentDescriptor, plan: BridgePlan): Record<string, unknown> {
  const model = resolveModel(agent.model, plan.policy);
  return {
    description: agent.description,
    system: agent.system,
    mode: agent.mode ?? "primary",
    model: { providerID: model.providerID, id: model.modelID },
    permissions:
      agent.permissions && agent.permissions.length > 0
        ? agent.permissions
        : [{ action: "*", resource: "*", effect: "allow" }],
  };
}

function toOpenCodeTool(tool: ToolDescriptor): Record<string, unknown> {
  return {
    name: tool.name,
    description: tool.description,
    input: tool.input,
    execute: tool.execute,
    namespace: tool.namespace,
  };
}

export function createBridgePlugin(plan: BridgePlan): BridgePlugin {
  const allowlists = new Map<string, Set<string>>();
  for (const agent of plan.agents) {
    if (agent.tools) allowlists.set(agent.id, new Set(agent.tools));
  }

  return {
    id: "foundry.bridge",
    async setup(ctx) {
      await ctx.agent.transform((editor) => {
        for (const agent of plan.agents) {
          editor.update(agent.id, (draft) => {
            Object.assign(draft, toOpenCodeAgent(agent, plan));
          });
        }
      });

      if (plan.tools.length > 0) {
        await ctx.tool.transform((editor) => {
          for (const tool of plan.tools) {
            editor.add(toOpenCodeTool(tool));
          }
        });
      }

      await ctx.model.transform((editor) => {
        const fallback = resolveModel(undefined, plan.policy);
        editor.default.set(fallback.providerID, fallback.modelID);
      });

      await ctx.session.hook("context", (event) => {
        const allowed = allowlists.get(event.agent);
        if (!allowed) return;
        for (const name of Object.keys(event.tools)) {
          if (!allowed.has(name)) delete event.tools[name];
        }
      });
    },
  };
}
```

- [ ] **Step 4: Update `src/bridge/index.ts`**

```ts
export * from "./plan";
export * from "./plugin";
```

> **Verification step:** confirm against installed `@opencode/sdk` typings
> (`Agent.Info` schema) whether an agent's model is expressed as
> `{ providerID, modelID }`, `{ providerID, id }`, or a nested `model` object. Adjust
> `toOpenCodeAgent` in `src/bridge/plugin.ts` to match. The agent `description`/`system`/`mode`
> fields are confirmed by the SDK docs; only the model field name is in question.

- [ ] **Step 5: Run tests and typecheck**

Run: `mise run test test/bridge/plugin.test.ts && mise run typecheck`
Expected: tests PASS, no type errors.

- [ ] **Step 6: Commit**

```bash
git add src/bridge/plugin.ts src/bridge/index.ts test/bridge/plugin.test.ts
git commit -m "feat: add OpenCode bridge plugin"
```

---

### Task 9: Event types & translator

**Files:**
- Create: `src/runtime/events.ts`
- Test: `test/runtime/events.test.ts`

**Interfaces:**
- Consumes: `Json` (Task 2), `FoundryError` (Task 2)
- Produces:
  - `type RunStatus`, `interface RunUsage`, `interface RunResult`, `interface Attachment`, `interface RunInput`
  - `type FoundryEvent`
  - `interface RawEvent { type: string; sessionID?: string; data?: Record<string, unknown> }`
  - `translateRawEvent(raw: RawEvent): FoundryEvent[]`

**Grounded event surface** (verified against `@opencode/schema` 2.4.2): events are shaped `{ id, created, type, data, … }` — the payload is under `data` (NOT `properties`). The relevant v2 events are `session.text.delta` (`data.delta`) for assistant text, and `session.message.content.updated` (`data.content: Part[]`) whose `tool` parts carry `{ name, state: { status: "streaming"|"running"|"completed"|"error", input, content?, error? } }`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { translateRawEvent } from "../../src/runtime/events";

describe("translateRawEvent", () => {
  it("maps session.text.delta to text.delta", () => {
    const events = translateRawEvent({
      type: "session.text.delta",
      sessionID: "ses_1",
      data: { sessionID: "ses_1", delta: "hello" },
    });
    expect(events).toEqual([{ type: "text.delta", text: "hello" }]);
  });

  it("ignores an empty text delta", () => {
    expect(translateRawEvent({ type: "session.text.delta", data: { delta: "" } })).toEqual([]);
  });

  it("maps a running tool part to tool.started", () => {
    const events = translateRawEvent({
      type: "session.message.content.updated",
      data: {
        content: [
          { type: "tool", id: "t1", name: "read", state: { status: "running", input: { filePath: "a.ts" } } },
        ],
      },
    });
    expect(events).toEqual([{ type: "tool.started", tool: "read", input: { filePath: "a.ts" } }]);
  });

  it("maps a completed tool part to tool.completed with joined text content", () => {
    const events = translateRawEvent({
      type: "session.message.content.updated",
      data: {
        content: [
          {
            type: "tool",
            id: "t1",
            name: "read",
            state: { status: "completed", input: { filePath: "a.ts" }, content: [{ type: "text", text: "file contents" }] },
          },
        ],
      },
    });
    expect(events).toEqual([{ type: "tool.completed", tool: "read", result: { content: "file contents" } }]);
  });

  it("maps an errored tool part to tool.failed", () => {
    const events = translateRawEvent({
      type: "session.message.content.updated",
      data: {
        content: [
          { type: "tool", id: "t1", name: "bash", state: { status: "error", input: {}, error: { message: "boom" } } },
        ],
      },
    });
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("tool.failed");
  });

  it("returns no events for unrelated events", () => {
    expect(translateRawEvent({ type: "session.updated" })).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `mise run test test/runtime/events.test.ts`
Expected: FAIL — cannot resolve `../../src/runtime/events`.

- [ ] **Step 3: Implement `src/runtime/events.ts`**

```ts
import type { Json } from "../types";
import { FoundryError } from "./errors";

export interface Attachment {
  uri: string;
  mimeType?: string;
}

export interface RunInput {
  prompt: string;
  directory?: string;
  files?: Attachment[];
  sessionID?: string;
  signal?: AbortSignal;
}

export type RunStatus = "completed" | "aborted" | "failed";

export interface RunUsage {
  inputTokens: number;
  outputTokens: number;
  cost: number;
}

export interface RunResult {
  runID: string;
  sessionID: string;
  output: string;
  status: RunStatus;
  usage?: RunUsage;
  error?: FoundryError;
}

export type ToolResultLike = { content: string; isError?: boolean };

export type FoundryEvent =
  | { type: "run.started"; runID: string; agentID: string; sessionID: string }
  | { type: "text.delta"; text: string }
  | { type: "tool.started"; tool: string; input: Json }
  | { type: "tool.completed"; tool: string; result: ToolResultLike }
  | { type: "tool.failed"; tool: string; error: FoundryError }
  | { type: "run.completed"; result: RunResult }
  | { type: "run.failed"; error: FoundryError };

export interface RawEvent {
  type: string;
  sessionID?: string;
  data?: Record<string, unknown>;
}

function toolContentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      const p = part as { type?: string; text?: string };
      return p.type === "text" && typeof p.text === "string" ? p.text : "";
    })
    .filter((text) => text.length > 0)
    .join("\n");
}

function translateToolPart(part: Record<string, unknown>): FoundryEvent | undefined {
  const tool = typeof part.name === "string" ? part.name : "unknown";
  const state = (part.state ?? {}) as Record<string, unknown>;
  const status = state.status;
  if (status === "completed") {
    return { type: "tool.completed", tool, result: { content: toolContentText(state.content) } };
  }
  if (status === "error") {
    const error = (state.error ?? {}) as { message?: string };
    return {
      type: "tool.failed",
      tool,
      error: new FoundryError({
        code: "RUN_FAILED",
        message: typeof error.message === "string" ? error.message : `Tool "${tool}" failed`,
      }),
    };
  }
  return { type: "tool.started", tool, input: (state.input ?? {}) as Json };
}

export function translateRawEvent(raw: RawEvent): FoundryEvent[] {
  const data = raw.data ?? {};

  if (raw.type === "session.text.delta") {
    const delta = typeof data.delta === "string" ? data.delta : "";
    return delta.length > 0 ? [{ type: "text.delta", text: delta }] : [];
  }

  if (raw.type === "session.message.content.updated") {
    const content = Array.isArray(data.content) ? data.content : [];
    const events: FoundryEvent[] = [];
    for (const part of content) {
      const p = part as Record<string, unknown>;
      if (p.type !== "tool") continue;
      const event = translateToolPart(p);
      if (event) events.push(event);
    }
    return events;
  }

  return [];
}
```

> **Verification step (do before committing):** confirm the event names
> (`session.text.delta`, `session.message.content.updated`) and the `data` payload
> shapes against the installed `@opencode/schema` typings
> (`node_modules/@opencode/schema/dist/event-manifest.d.ts` and `session-event.d.ts`).
> If they differ in this version, update the two `raw.type` comparisons and the
> fixtures. This is the only SDK-shape dependency in the pure layer.

- [ ] **Step 4: Run tests and typecheck**

Run: `mise run test test/runtime/events.test.ts && mise run typecheck`
Expected: tests PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/runtime/events.ts test/runtime/events.test.ts
git commit -m "feat: add canonical FoundryEvent model and translator"
```

---

### Task 10: Foundry runtime — embedded, run & stream

**Files:**
- Create: `src/runtime/runtime.ts`, `src/runtime/foundry.ts`, `src/runtime/index.ts`
- Test: `test/runtime/foundry.test.ts`

**Interfaces:**
- Consumes: `FoundryConfig` (Task 5), `loadAgents` (Task 6), `buildBridgePlan`/`validateToolReferences` (Task 7), `createBridgePlugin` (Task 8), `resolveModel` (Task 3), `translateRawEvent`, `FoundryEvent`, `RunInput`, `RunResult` (Task 9), `FoundryError`, `normalizeError` (Task 2)
- Produces:
  - `interface Host` (internal): `sessions`, `events`, `close`
  - `interface Foundry { agents: ReadonlyMap<string, AgentDescriptor>; run; stream; close }`
  - `createFoundry(config: FoundryConfig): Promise<Foundry>`

This task introduces a small internal `Host` abstraction so tests can inject a fake host and the embedded/client variants stay swappable.

- [ ] **Step 1: Write the failing test (with a fake host)**

```ts
import { describe, expect, it } from "vitest";
import { createFoundry } from "../../src/runtime/foundry";
import { defineAgent } from "../../src/descriptors/agent";
import type { FoundryEvent } from "../../src/runtime/events";

const policy = {
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "big" },
  },
  defaultTier: "balanced" as const,
};

function fakeHost() {
  const raw = [
    { type: "session.text.delta", data: { sessionID: "ses_1", delta: "hi" } },
    { type: "session.text.delta", data: { sessionID: "ses_1", delta: " there" } },
  ];
  let closed = false;
  const host = {
    sessions: {
      create: async () => ({ id: "ses_1" }),
      prompt: async () => {},
      switchAgent: async () => {},
      switchModel: async () => {},
    },
    events: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          for (const event of raw) yield event;
        },
      }),
    },
    async close() {
      closed = true;
    },
  };
  return { host, isClosed: () => closed };
}

describe("createFoundry (embedded via injected host)", () => {
  it("builds an agent catalog keyed by id", async () => {
    const agents = [defineAgent({ id: "architect", description: "d", system: "s" })];
    const { host } = fakeHost();
    const foundry = await createFoundry({ modelPolicy: policy, agents }, { __host: host } as never);
    expect([...foundry.agents.keys()]).toEqual(["architect"]);
  });

  it("streams text deltas then a completed result", async () => {
    const agents = [defineAgent({ id: "architect", description: "d", system: "s" })];
    const { host } = fakeHost();
    const foundry = await createFoundry({ modelPolicy: policy, agents }, { __host: host } as never);

    const events: FoundryEvent[] = [];
    for await (const event of foundry.stream("architect", { prompt: "design" })) {
      events.push(event);
    }

    expect(events[0].type).toBe("run.started");
    expect(events.filter((e) => e.type === "text.delta")).toHaveLength(2);
    const last = events.at(-1);
    expect(last?.type).toBe("run.completed");
  });

  it("run() resolves to the final result with joined output", async () => {
    const agents = [defineAgent({ id: "architect", description: "d", system: "s" })];
    const { host } = fakeHost();
    const foundry = await createFoundry({ modelPolicy: policy, agents }, { __host: host } as never);

    const result = await foundry.run("architect", { prompt: "design" });
    expect(result.status).toBe("completed");
    expect(result.output).toBe("hi there");
    expect(result.sessionID).toBe("ses_1");
  });

  it("throws UNKNOWN_AGENT for an unknown id", async () => {
    const { host } = fakeHost();
    const foundry = await createFoundry({ modelPolicy: policy }, { __host: host } as never);
    await expect(foundry.run("nope", { prompt: "x" })).rejects.toThrowError(/nope/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `mise run test test/runtime/foundry.test.ts`
Expected: FAIL — cannot resolve `../../src/runtime/foundry`.

- [ ] **Step 3: Implement `src/runtime/runtime.ts`**

```ts
import { FoundryError, normalizeError } from "./errors";
import type { RawEvent } from "./events";
import type { BridgePlugin } from "../bridge/plugin";
import type { RuntimeOptions } from "../config/config";

export interface HostSession {
  id: string;
}

export interface Host {
  sessions: {
    create(input: { location: { directory: string } }): Promise<HostSession>;
    prompt(input: { sessionID: string; text: string }): Promise<unknown>;
    switchAgent(input: { sessionID: string; agent: string }): Promise<unknown>;
    switchModel(input: {
      sessionID: string;
      model: { providerID: string; id: string };
    }): Promise<unknown>;
  };
  events: {
    subscribe(input?: { signal?: AbortSignal }): AsyncIterable<RawEvent>;
  };
  close(): Promise<void>;
}

export async function createHost(
  options: RuntimeOptions | undefined,
  plugin: BridgePlugin,
): Promise<Host> {
  const mode = options?.mode ?? "embedded";
  try {
    if (mode === "embedded") {
      const { OpenCode } = await import("@opencode/sdk");
      const host = await OpenCode.create({ plugins: [plugin as never] });
      return host as unknown as Host;
    }
    throw new FoundryError({
      code: "RUNTIME_BOOT_FAILED",
      message: "Client runtime mode is not yet implemented",
    });
  } catch (error) {
    throw normalizeError(error, "RUNTIME_BOOT_FAILED", "Failed to start OpenCode runtime");
  }
}
```

> **Client-mode note (verified against `@opencode/client` 2.4.2):** the real client
> exposes `OpenCode.make({ baseUrl, headers })` (synchronous) with a `session`
> (singular) / `event` surface — it does not match the internal `Host`
> (`sessions`/`events`). Client mode is therefore **deferred in v1**: the client
> branch throws an explicit `RUNTIME_BOOT_FAILED`. Deferred to a follow-up spec item.

- [ ] **Step 4: Implement `src/runtime/foundry.ts`**

```ts
import type { FoundryConfig } from "../config/config";
import type { AgentDescriptor } from "../descriptors/agent";
import { resolveModel } from "../descriptors/model";
import { buildBridgePlan, validateToolReferences } from "../bridge/plan";
import { createBridgePlugin } from "../bridge/plugin";
import { loadAgents } from "../loader/loadAgents";
import { FoundryError, normalizeError } from "./errors";
import { translateRawEvent, type FoundryEvent, type RunInput, type RunResult } from "./events";
import { createHost, type Host } from "./runtime";

export interface Foundry {
  readonly agents: ReadonlyMap<string, AgentDescriptor>;
  run(agent: AgentDescriptor | string, input: RunInput): Promise<RunResult>;
  stream(agent: AgentDescriptor | string, input: RunInput): AsyncIterable<FoundryEvent>;
  close(): Promise<void>;
}

interface FoundryInternals {
  __host?: Host;
}

function newRunID(): string {
  return `run_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

export async function createFoundry(
  config: FoundryConfig,
  internals: FoundryInternals = {},
): Promise<Foundry> {
  const agents = Array.isArray(config.agents)
    ? config.agents
    : typeof config.agents === "string"
      ? await loadAgents(config.agents)
      : [];

  const catalog = new Map(agents.map((agent) => [agent.id, agent]));
  const plan = buildBridgePlan(config, agents);
  validateToolReferences(plan);

  let host: Host | undefined = internals.__host;
  let closed = false;

  async function ensureHost(): Promise<Host> {
    if (!host) {
      host = await createHost(config.runtime, createBridgePlugin(plan));
    }
    return host;
  }

  function resolveDescriptor(ref: AgentDescriptor | string): AgentDescriptor {
    if (typeof ref !== "string") return ref;
    const descriptor = catalog.get(ref);
    if (!descriptor) {
      throw new FoundryError({
        code: "UNKNOWN_AGENT",
        message: `Unknown agent "${ref}"`,
      });
    }
    return descriptor;
  }

  async function* stream(
    ref: AgentDescriptor | string,
    input: RunInput,
  ): AsyncIterable<FoundryEvent> {
    const descriptor = resolveDescriptor(ref);
    const runID = newRunID();
    const model = resolveModel(descriptor.model, plan.policy);
    const runtime = await ensureHost();

    const session = input.sessionID
      ? { id: input.sessionID }
      : await runtime.sessions.create({ location: { directory: input.directory ?? process.cwd() } });

    await runtime.sessions.switchAgent({ sessionID: session.id, agent: descriptor.id });
    await runtime.sessions.switchModel({
      sessionID: session.id,
      model: { providerID: model.providerID, id: model.modelID },
    });

    yield { type: "run.started", runID, agentID: descriptor.id, sessionID: session.id };

    const deltas: string[] = [];
    let failure: FoundryError | undefined;
    let aborted = false;

    try {
      await runtime.sessions.prompt({ sessionID: session.id, text: input.prompt });
      for await (const raw of runtime.events.subscribe({ signal: input.signal })) {
        const eventSession = raw.data?.sessionID;
        if (typeof eventSession === "string" && eventSession !== session.id) continue;
        for (const event of translateRawEvent(raw)) {
          if (event.type === "text.delta") deltas.push(event.text);
          yield event;
        }
      }
    } catch (error) {
      aborted = input.signal?.aborted ?? false;
      failure = normalizeError(error, aborted ? "ABORTED" : "RUN_FAILED");
    }

    if (failure) {
      yield { type: "run.failed", error: failure };
      return;
    }

    const result: RunResult = {
      runID,
      sessionID: session.id,
      output: deltas.join(""),
      status: aborted ? "aborted" : "completed",
    };
    yield { type: "run.completed", result };
  }

  async function run(ref: AgentDescriptor | string, input: RunInput): Promise<RunResult> {
    let last: FoundryEvent | undefined;
    for await (const event of stream(ref, input)) {
      last = event;
    }
    if (last?.type === "run.completed") return last.result;
    if (last?.type === "run.failed") throw last.error;
    throw new FoundryError({ code: "RUN_FAILED", message: "Run produced no terminal event" });
  }

  return {
    agents: catalog,
    run,
    stream,
    async close() {
      if (closed) return;
      closed = true;
      if (host) await host.close();
    },
  };
}
```

- [ ] **Step 5: Create `src/runtime/index.ts`**

```ts
export * from "./errors";
export * from "./events";
export * from "./runtime";
export * from "./foundry";
```

- [ ] **Step 6: Run tests and typecheck**

Run: `mise run test test/runtime/foundry.test.ts && mise run typecheck`
Expected: 4 tests PASS, no type errors.

- [ ] **Step 7: Commit**

```bash
git add src/runtime test/runtime/foundry.test.ts
git commit -m "feat: add Foundry runtime with run and stream"
```

---

### Task 11: Public API barrel, README & build verification

**Files:**
- Modify: `src/index.ts`
- Create: `README.md`
- Test: `test/index.test.ts` (extend)

**Interfaces:**
- Consumes: all modules
- Produces: the single public entrypoint `@foundry/core`

- [ ] **Step 1: Extend the smoke test to assert the public surface**

```ts
import { describe, expect, it } from "vitest";
import * as api from "../src/index";

describe("public API", () => {
  it("exposes a version string", () => {
    expect(api.VERSION).toBeTypeOf("string");
  });

  it("exposes the core functions", () => {
    for (const name of [
      "createFoundry",
      "defineAgent",
      "defineConfig",
      "defineModelPolicy",
      "defineTool",
      "loadAgents",
    ] as const) {
      expect(api[name]).toBeTypeOf("function");
    }
  });

  it("does not expose internal helpers", () => {
    for (const name of [
      "createHost",
      "translateRawEvent",
      "normalizeError",
      "fromZodError",
      "parseFrontmatter",
      "buildBridgePlan",
      "BridgePlugin",
    ]) {
      expect((api as Record<string, unknown>)[name]).toBeUndefined();
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `mise run test test/index.test.ts`
Expected: FAIL — `createFoundry` etc. not exported from `../src/index`.

- [ ] **Step 3: Implement `src/index.ts`**

Curated public surface (explicit named exports; internals stay internal):

```ts
export const VERSION = "0.0.0";

export type { Json, JSONSchema } from "./types";

export { defineAgent, type AgentDescriptor } from "./descriptors/agent";
export {
  defineTool,
  type ToolDescriptor,
  type ToolResult,
  type ToolContext,
} from "./descriptors/tool";
export {
  defineModelPolicy,
  resolveModel,
  type ModelPolicy,
  type ModelRef,
  type ModelTier,
  type ConcreteModel,
} from "./descriptors/model";
export type { PermissionRule } from "./descriptors/permission";

export {
  defineConfig,
  type FoundryConfig,
  type RuntimeOptions,
  type AgentsConfig,
} from "./config/config";

export { loadAgents } from "./loader/loadAgents";

export { createFoundry, type Foundry } from "./runtime/foundry";
export { FoundryError, isFoundryError, type FoundryErrorCode } from "./runtime/errors";
export type {
  FoundryEvent,
  RunInput,
  RunResult,
  RunStatus,
  RunUsage,
  Attachment,
} from "./runtime/events";
```

- [ ] **Step 4: Run tests and typecheck**

Run: `mise run test && mise run typecheck`
Expected: entire suite PASS, no type errors.

- [ ] **Step 5: Create `README.md`**

```md
# @foundry/core

Fundamental primitives for defining and running LLM agents on top of the
[OpenCode SDK](https://opencode.ai/docs/sdk/).

The shared core of the foundry software factory: provider-agnostic agents,
a tool registry, and a thin runtime — reused by every agent we build.

## Install

```sh
pnpm add @foundry/core @opencode/sdk
```

## Define an agent (code)

```ts
import { defineAgent, defineModelPolicy, createFoundry } from "@foundry/core";

const modelPolicy = defineModelPolicy({
  tiers: {
    fast: { providerID: "ollama", modelID: "llama3.2" },
    balanced: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    powerful: { providerID: "openrouter", modelID: "some/model" },
  },
  defaultTier: "balanced",
});

const architect = defineAgent({
  id: "architect",
  description: "Turns an idea into a design plan",
  system: "You are the Architect.",
  model: { tier: "powerful" },
  tools: ["read", "grep", "glob"],
});

const foundry = await createFoundry({ modelPolicy, agents: [architect] });

const result = await foundry.run("architect", { prompt: "Design a CLI todo app" });
console.log(result.output);

await foundry.close();
```

## Or author agents as markdown

```md
---
id: architect
description: Turns an idea into a design plan
model: { tier: powerful }
tools: [read, grep, glob]
---

You are the Architect. Given an idea, produce a design plan.
```

```ts
const foundry = await createFoundry({ modelPolicy, agents: "./agents" });
```

## Streaming

```ts
for await (const event of foundry.stream("architect", { prompt: "Design a CLI todo app" })) {
  if (event.type === "text.delta") process.stdout.write(event.text);
}
```

## Status

Foundation only. Multi-agent orchestration, the agent library, and interfaces
(CLI/UI) are separate, later layers built on this core.
```

- [ ] **Step 6: Verify the build**

Run: `mise run build`
Expected: `dist/index.js` and `dist/index.d.ts` produced with no errors.

- [ ] **Step 7: Commit**

```bash
git add src/index.ts test/index.test.ts README.md
git commit -m "feat: export public API surface and add README"
```

---

## Self-Review

**Spec coverage:**
- Architecture layering (spec §4) → Tasks 1, 7, 8, 10 (pure layers + bridge + runtime).
- Bridge plugin (spec §4.2) → Task 8.
- Execution flow run/stream (spec §4.3) → Task 10.
- Runtime options embedded/client (spec §4.4) → Task 10 (`createHost`).
- Data model (spec §5) → Tasks 3, 4, 5, 9.
- Authoring surfaces define* + markdown + config (spec §6) → Tasks 3, 4, 5, 6, 11.
- Package structure & toolchain (spec §7) → Task 1.
- Error model (spec §8) → Task 2 (normalization used in 8, 10).
- Testing strategy (spec §9) → pure unit tests (3–9), bridge stub tests (8), runtime fake-host tests (10).
- Open questions (spec §10) → package name recorded in Task 1 `package.json`; deterministic model handled by the injected fake host in Task 10 (integration against a real model remains a follow-up once the SDK event shape is confirmed).

**Placeholder scan:** No "TBD/TODO"; the two `Verification step` notes are concrete, bounded actions against installed SDK typings, not deferred implementation.

**Type consistency:** `AgentDescriptor`, `ToolDescriptor`, `ModelPolicy`, `ModelRef`, `concreteModel`, `resolveModel`, `RunInput`, `RunResult`, `FoundryEvent`, `Foundry` are defined once and referenced consistently. `createFoundry(config, internals?)` is used with `{ __host }` in tests; the second parameter is documented as test-injection only.
