/** Any JSON-serializable value. */
export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

/** A JSON Schema object describing a tool's input. */
export type JSONSchema = Record<string, unknown>;
