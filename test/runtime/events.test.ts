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
