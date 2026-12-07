import type { EventSink, SinkEvent } from "./contract";
import type { ResolvedSink } from "./resolve";

/** The maximum time `Foundry.close()` waits for one sink to close. */
export const SINK_CLOSE_TIMEOUT_MS = 5_000;

/** A synchronous sink fan-out with isolated errors and a bounded close. */
export interface SinkDispatcher {
  emit(event: SinkEvent): void;
  close(): Promise<void>;
}

function matches(sink: EventSink, event: SinkEvent): boolean {
  if (sink.scopes !== undefined && !sink.scopes.includes(event.scope)) return false;
  if (sink.types !== undefined && !sink.types.includes(event.event.type)) return false;
  return true;
}

function withTimeout(promise: Promise<void>, milliseconds: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    promise.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Creates a synchronous dispatcher for the resolved plugin sinks.
 *
 * A throwing `onEvent` is reported to `onError` (a throw there is swallowed)
 * and never escapes. `close` sets the closed flag before closing sinks in config
 * order, so events emitted during or after close are dropped. Each sink's close
 * is bounded by `SINK_CLOSE_TIMEOUT_MS`, errors are isolated, and repeated calls
 * return the same promise.
 */
export function createSinkDispatcher(sinks: readonly ResolvedSink[]): SinkDispatcher {
  let closed = false;
  let closing: Promise<void> | undefined;

  return {
    emit(event) {
      if (closed) return;
      for (const { sink } of sinks) {
        if (!matches(sink, event)) continue;
        try {
          sink.onEvent(event);
        } catch (error) {
          try {
            sink.onError?.(error, event);
          } catch {}
        }
      }
    },
    close() {
      if (closing !== undefined) return closing;
      closed = true;
      closing = (async () => {
        for (const { sink } of sinks) {
          if (sink.close === undefined) continue;
          try {
            await withTimeout(
              Promise.resolve().then(() => sink.close!()),
              SINK_CLOSE_TIMEOUT_MS,
            );
          } catch {}
        }
      })();
      return closing;
    },
  };
}
