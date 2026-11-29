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

export const toolDescriptorSchema = z.strictObject({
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
