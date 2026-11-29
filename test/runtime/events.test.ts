import { describe, expect, it } from "vitest";
import { createEventTranslator, translateRawEvent } from "../../src/runtime/events";

describe("translateRawEvent", () => {
  it("maps session.text.delta to text.delta", () => {
    const events = translateRawEvent({
      type: "session.text.delta",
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

  it("ignores a streaming tool part (partial input)", () => {
    const events = translateRawEvent({
      type: "session.message.content.updated",
      data: {
        content: [{ type: "tool", id: "t1", name: "read", state: { status: "streaming", input: '{"file' } }],
      },
    });
    expect(events).toEqual([]);
  });

  it("ignores an unknown tool status", () => {
    const events = translateRawEvent({
      type: "session.message.content.updated",
      data: {
        content: [{ type: "tool", id: "t1", name: "read", state: { status: "mystery" } }],
      },
    });
    expect(events).toEqual([]);
  });

  it("joins multi-part text content for a completed tool", () => {
    const events = translateRawEvent({
      type: "session.message.content.updated",
      data: {
        content: [
          {
            type: "tool",
            id: "t1",
            name: "read",
            state: {
              status: "completed",
              input: {},
              content: [
                { type: "text", text: "line 1" },
                { type: "text", text: "line 2" },
              ],
            },
          },
        ],
      },
    });
    expect(events).toEqual([
      { type: "tool.completed", tool: "read", result: { content: "line 1\nline 2" } },
    ]);
  });

  it("includes file parts by uri in a completed tool result", () => {
    const events = translateRawEvent({
      type: "session.message.content.updated",
      data: {
        content: [
          {
            type: "tool",
            id: "t1",
            name: "read",
            state: {
              status: "completed",
              input: {},
              content: [
                { type: "text", text: "see" },
                { type: "file", uri: "file:///a.ts", mime: "text/plain" },
              ],
            },
          },
        ],
      },
    });
    expect(events).toEqual([
      { type: "tool.completed", tool: "read", result: { content: "see\nfile:///a.ts" } },
    ]);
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
    if (events[0].type === "tool.failed") {
      expect(events[0].error.message).toBe("boom");
    }
  });

  it("maps multiple tool parts in one update", () => {
    const events = translateRawEvent({
      type: "session.message.content.updated",
      data: {
        content: [
          { type: "tool", id: "t1", name: "read", state: { status: "running", input: {} } },
          { type: "tool", id: "t2", name: "grep", state: { status: "running", input: {} } },
        ],
      },
    });
    expect(events.map((e) => (e.type === "tool.started" ? e.tool : ""))).toEqual(["read", "grep"]);
  });

  it("returns no events for unrelated events", () => {
    expect(translateRawEvent({ type: "session.updated" })).toEqual([]);
  });
});

describe("createEventTranslator", () => {
  it("correlates the tool name from input.started with a completed tool", () => {
    const translate = createEventTranslator();
    expect(
      translate({ type: "session.tool.input.started", data: { id: "t1", name: "write" } }),
    ).toEqual([{ type: "tool.started", tool: "write", input: {} }]);
    expect(
      translate({ type: "session.tool.success", data: { id: "t1", content: [{ type: "text", text: "ok" }] } }),
    ).toEqual([{ type: "tool.completed", tool: "write", result: { content: "ok" } }]);
  });

  it("correlates the tool name with a failed tool", () => {
    const translate = createEventTranslator();
    translate({ type: "session.tool.input.started", data: { id: "t2", name: "bash" } });
    const events = translate({ type: "session.tool.failed", data: { id: "t2", error: { message: "boom" } } });
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("tool.failed");
    if (events[0].type === "tool.failed") {
      expect(events[0].tool).toBe("bash");
      expect(events[0].error.message).toBe("boom");
    }
  });

  it("falls back to unknown when no name was seen", () => {
    const translate = createEventTranslator();
    expect(translate({ type: "session.tool.success", data: { id: "x", content: [] } })).toEqual([
      { type: "tool.completed", tool: "unknown", result: { content: "" } },
    ]);
  });

  it("still translates text deltas", () => {
    const translate = createEventTranslator();
    expect(translate({ type: "session.text.delta", data: { delta: "hi" } })).toEqual([
      { type: "text.delta", text: "hi" },
    ]);
  });
});
