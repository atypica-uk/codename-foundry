import { describe, expect, it, vi } from "vitest";
import {
  createSinkDispatcher,
  SINK_CLOSE_TIMEOUT_MS,
} from "../../src/plugins/dispatcher";
import {
  BROKERED_TOOL_NAMES,
  SINK_DISPATCH,
  dispatchSink,
  knownBrokeredTools,
  readSinkContext,
  withSinkContext,
} from "../../src/plugins/sinkContext";
import type { EventSink, SinkEvent } from "../../src/plugins/contract";
import type { ResolvedSink } from "../../src/plugins/resolve";
import type { Foundry } from "../../src/runtime/foundry";
import type { RunInput } from "../../src/runtime/events";

function runStarted(runID = "run-1"): SinkEvent {
  return {
    scope: "run",
    runID,
    event: { type: "run.started", runID, agentID: "a", sessionID: "s" },
  };
}

function runText(runID = "run-1"): SinkEvent {
  return { scope: "run", runID, event: { type: "text.delta", text: "x" } };
}

function runCompleted(runID = "run-1"): SinkEvent {
  return {
    scope: "run",
    runID,
    event: {
      type: "run.completed",
      result: { runID, sessionID: "s", output: "x", status: "completed" },
    },
  };
}

const workflowStarted: SinkEvent = {
  scope: "workflow",
  event: { type: "workflow.started", workflowID: "wf", runID: "wf-run" },
};

const executorStarted: SinkEvent = {
  scope: "executor",
  event: { type: "executor.step.started", executorID: "exec", step: "image" },
};

const stepEvent: SinkEvent = {
  scope: "workflow",
  event: {
    type: "step.event",
    workflowID: "wf",
    stepID: "step",
    event: { type: "text.delta", text: "x" },
  },
};

function resolved(id: string, sink: EventSink): ResolvedSink {
  return { pluginID: `plugin-${id}`, sink };
}

describe("sink dispatcher", () => {
  it("filters by scope and defaults to every scope", () => {
    const runOnly: SinkEvent[] = [];
    const all: SinkEvent[] = [];
    const dispatcher = createSinkDispatcher([
      resolved("run", {
        id: "run",
        scopes: ["run"],
        onEvent: (event) => runOnly.push(event),
      }),
      resolved("all", { id: "all", onEvent: (event) => all.push(event) }),
    ]);

    dispatcher.emit(runStarted());
    dispatcher.emit(workflowStarted);
    dispatcher.emit(executorStarted);

    expect(runOnly).toHaveLength(1);
    expect(runOnly[0]?.scope).toBe("run");
    expect(all).toHaveLength(3);
  });

  it("filters by the outer event type", () => {
    const completed: SinkEvent[] = [];
    const innerText: SinkEvent[] = [];
    const outerStep: SinkEvent[] = [];
    const dispatcher = createSinkDispatcher([
      resolved("completed", {
        id: "completed",
        types: ["run.completed"],
        onEvent: (event) => completed.push(event),
      }),
      resolved("inner", {
        id: "inner",
        types: ["text.delta"],
        onEvent: (event) => innerText.push(event),
      }),
      resolved("outer", {
        id: "outer",
        types: ["step.event"],
        onEvent: (event) => outerStep.push(event),
      }),
    ]);

    dispatcher.emit(runText());
    dispatcher.emit(runStarted());
    dispatcher.emit(runCompleted());
    dispatcher.emit(stepEvent);

    expect(completed).toHaveLength(1);
    expect(completed[0]?.event.type).toBe("run.completed");
    expect(innerText).toHaveLength(1);
    expect(innerText[0]?.event.type).toBe("text.delta");
    expect(outerStep).toHaveLength(1);
    expect(outerStep[0]?.event.type).toBe("step.event");
  });

  it("delivers in config order and passes the same event object", () => {
    const order: string[] = [];
    const seen: SinkEvent[] = [];
    const dispatcher = createSinkDispatcher([
      resolved("a", {
        id: "a",
        onEvent: (event) => {
          order.push("a");
          seen.push(event);
        },
      }),
      resolved("b", {
        id: "b",
        onEvent: (event) => {
          order.push("b");
          seen.push(event);
        },
      }),
    ]);
    const event = runText();

    dispatcher.emit(event);

    expect(order).toEqual(["a", "b"]);
    expect(seen[0]).toBe(event);
    expect(seen[1]).toBe(event);
  });

  it("isolates sink errors and keeps delivering to later sinks", () => {
    const seen: SinkEvent[] = [];
    const later: SinkEvent[] = [];
    const errors: unknown[] = [];
    const dispatcher = createSinkDispatcher([
      resolved("thrower", {
        id: "thrower",
        onEvent: () => {
          throw new Error("boom");
        },
        onError: (error, event) => {
          errors.push(error);
          seen.push(event);
        },
      }),
      resolved("later", { id: "later", onEvent: (event) => later.push(event) }),
    ]);

    expect(() => dispatcher.emit(runText())).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(seen).toHaveLength(1);
    expect(later).toHaveLength(1);
  });

  it("swallows a throwing onError and a missing onError", () => {
    const dispatcher = createSinkDispatcher([
      resolved("onerror", {
        id: "onerror",
        onEvent: () => {
          throw new Error("boom");
        },
        onError: () => {
          throw new Error("onError boom");
        },
      }),
      resolved("missing", {
        id: "missing",
        onEvent: () => {
          throw new Error("boom");
        },
      }),
    ]);

    expect(() => dispatcher.emit(runText())).not.toThrow();
  });

  it("closes sinks once, in order, for sync and async closes", async () => {
    const order: string[] = [];
    const dispatcher = createSinkDispatcher([
      resolved("sync", {
        id: "sync",
        onEvent: () => {},
        close: () => {
          order.push("sync");
        },
      }),
      resolved("async", {
        id: "async",
        onEvent: () => {},
        close: async () => {
          order.push("async");
        },
      }),
    ]);

    const first = dispatcher.close();
    const second = dispatcher.close();
    await Promise.all([first, second]);

    expect(order).toEqual(["sync", "async"]);
    expect(first).toBe(second);
  });

  it("bounds a never-resolving close", async () => {
    vi.useFakeTimers();
    try {
      const dispatcher = createSinkDispatcher([
        resolved("hang", {
          id: "hang",
          onEvent: () => {},
          close: () => new Promise<void>(() => {}),
        }),
      ]);

      const closing = dispatcher.close();
      await vi.advanceTimersByTimeAsync(SINK_CLOSE_TIMEOUT_MS);
      await expect(closing).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("isolates a throwing close and keeps closing later sinks", async () => {
    const closed: string[] = [];
    const dispatcher = createSinkDispatcher([
      resolved("thrower", {
        id: "thrower",
        onEvent: () => {},
        close: () => {
          throw new Error("close boom");
        },
      }),
      resolved("later", {
        id: "later",
        onEvent: () => {},
        close: () => {
          closed.push("later");
        },
      }),
    ]);

    await expect(dispatcher.close()).resolves.toBeUndefined();
    expect(closed).toEqual(["later"]);
  });

  it("does not deliver after close", async () => {
    const seen: SinkEvent[] = [];
    const dispatcher = createSinkDispatcher([
      resolved("s", { id: "s", onEvent: (event) => seen.push(event) }),
    ]);

    await dispatcher.close();
    dispatcher.emit(runText());

    expect(seen).toHaveLength(0);
  });
});

describe("sink context helpers", () => {
  it("round-trips workflow, step and parallel context", () => {
    const input: RunInput = { prompt: "x" };
    const withContext = withSinkContext(input, {
      workflowID: "wf",
      stepID: "step",
      parallelID: "branch",
    });

    expect(readSinkContext(withContext)).toEqual({
      workflowID: "wf",
      stepID: "step",
      parallelID: "branch",
    });
    expect(readSinkContext(input)).toBeUndefined();
  });

  it("dispatches through the hidden host symbol", () => {
    const seen: SinkEvent[] = [];
    const host = {
      [SINK_DISPATCH]: (event: SinkEvent) => seen.push(event),
    } as unknown as Foundry;

    dispatchSink(host, runStarted());

    expect(seen).toHaveLength(1);
    expect(seen[0]?.scope).toBe("run");
  });

  it("reads brokered tool names from the hidden host symbol", () => {
    expect(knownBrokeredTools({} as Foundry)).toEqual([]);
    expect(
      knownBrokeredTools({
        [BROKERED_TOOL_NAMES]: ["lookup"],
      } as unknown as Foundry),
    ).toEqual(["lookup"]);
  });
});
