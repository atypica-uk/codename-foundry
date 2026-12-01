import type { FoundryConfig } from "../config/config";
import type { AgentDescriptor } from "../descriptors/agent";
import { resolveModel } from "../descriptors/model";
import { buildBridgePlan, validateToolReferences } from "../bridge/plan";
import { createBridgePlugin } from "../bridge/plugin";
import { loadAgents } from "../loader/loadAgents";
import { FoundryError, normalizeError } from "./errors";
import {
  createEventTranslator,
  type FoundryEvent,
  type RawEvent,
  type RunInput,
  type RunResult,
} from "./events";
import { classifyRunError } from "./resilience";
import { createHost, type Host } from "./runtime";
import { newID } from "./ids";

const HINT_DEADLINE_MS = 250;
const FINAL_DEADLINE_MS = 5000;

type DeadlineStage = "hint" | "final";

type StreamOutcome =
  | { kind: "wait" }
  | { kind: "abort" }
  | { kind: "deadline"; stage: DeadlineStage }
  | { kind: "event"; result: IteratorResult<RawEvent> }
  | { kind: "readError"; error: unknown };

/** The runtime handle: run/stream agents over the configured catalog and model policy. */
export interface Foundry {
  readonly agents: ReadonlyMap<string, AgentDescriptor>;
  run(agent: AgentDescriptor | string, input: RunInput): Promise<RunResult>;
  stream(agent: AgentDescriptor | string, input: RunInput): AsyncIterable<FoundryEvent>;
  close(): Promise<void>;
}

interface FoundryInternals {
  __host?: Host;
}

/** Boots a `Foundry` from a config (host is started lazily on first run). */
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

  const configuredModels = new Set<string>();
  for (const tier of Object.values(plan.policy.tiers)) {
    for (const model of Array.isArray(tier) ? tier : [tier]) {
      configuredModels.add(`${model.providerID}/${model.modelID}`);
    }
  }
  for (const agent of agents) {
    if (agent.model && "providerID" in agent.model) {
      configuredModels.add(`${agent.model.providerID}/${agent.model.modelID}`);
    }
  }

  const validatedDirectories = new Set<string>();
  let host: Host | undefined = internals.__host;
  let closed = false;

  async function ensureHost(): Promise<Host> {
    if (!host) {
      host = await createHost(config.runtime, createBridgePlugin(plan));
    }
    return host;
  }

  async function validateModels(
    runtime: Host,
    input: RunInput,
    directory: string,
  ): Promise<void> {
    if (config.validateModels === false) return;
    if (input.sessionID) return;
    if (!runtime.models) return;
    if (validatedDirectories.has(directory)) return;

    let available: Array<{ providerID: string; modelID: string }>;
    try {
      available = await runtime.models.list({
        location: { directory },
        signal: input.signal,
      });
    } catch {
      return;
    }
    if (available.length === 0) return;

    const listed = new Set(available.map((model) => `${model.providerID}/${model.modelID}`));
    const missing = [...configuredModels].filter((model) => !listed.has(model));
    if (missing.length > 0) {
      throw new FoundryError({
        code: "MODEL_UNAVAILABLE",
        kind: "environment",
        message: `Unknown model(s): ${missing.join(", ")}`,
        details: { missing },
      });
    }

    validatedDirectories.add(directory);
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
    const runID = newID("run");
    const model = resolveModel(descriptor.model, plan.policy);
    const directory = input.directory ?? process.cwd();

    let runtime: Host;
    let sessionID: string;
    try {
      runtime = await ensureHost();
      await validateModels(runtime, input, directory);
      sessionID = input.sessionID
        ? input.sessionID
        : (await runtime.sessions.create({ location: { directory } })).id;
      await runtime.sessions.switchAgent({ sessionID, agent: descriptor.id });
      await runtime.sessions.switchModel({
        sessionID,
        model: { providerID: model.providerID, id: model.modelID },
      });
    } catch (error) {
      yield {
        type: "run.failed",
        error: normalizeError(error, "RUN_FAILED", "Failed to prepare run"),
      };
      return;
    }

    yield { type: "run.started", runID, agentID: descriptor.id, sessionID };

    const deltas: string[] = [];
    let failure: FoundryError | undefined;
    let aborted = false;

    const controller = new AbortController();
    const relayAbort = () => controller.abort();
    if (input.signal) {
      if (input.signal.aborted) controller.abort();
      else input.signal.addEventListener("abort", relayAbort, { once: true });
    }

    let pendingRead: Promise<IteratorResult<RawEvent>> | undefined;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    let deadline: Promise<StreamOutcome> | undefined;
    let deadlineStage: DeadlineStage | undefined;
    let detachAbort: (() => void) | undefined;

    const clearDeadline = () => {
      if (deadlineTimer !== undefined) {
        clearTimeout(deadlineTimer);
        deadlineTimer = undefined;
      }
      deadline = undefined;
      deadlineStage = undefined;
    };

    const installDeadline = (ms: number, stage: DeadlineStage) => {
      clearDeadline();
      deadlineStage = stage;
      deadline = new Promise<StreamOutcome>((resolve) => {
        deadlineTimer = setTimeout(() => resolve({ kind: "deadline", stage }), ms);
      });
    };

    const callerSignal = input.signal;
    const abortResolved = callerSignal
      ? new Promise<StreamOutcome>((resolve) => {
          if (callerSignal.aborted) {
            resolve({ kind: "abort" });
            return;
          }
          const onAbort = () => resolve({ kind: "abort" });
          callerSignal.addEventListener("abort", onAbort, { once: true });
          detachAbort = () => callerSignal.removeEventListener("abort", onAbort);
        })
      : undefined;

    try {
      const iterator = runtime.events.subscribe({ signal: controller.signal })[Symbol.asyncIterator]();
      const translate = createEventTranslator();

      const startRead = (): Promise<StreamOutcome> => {
        const read = iterator.next();
        pendingRead = read;
        return read.then(
          (result): StreamOutcome => ({ kind: "event", result }),
          (error): StreamOutcome => ({ kind: "readError", error }),
        );
      };

      let pending = startRead();

      await runtime.sessions.prompt({
        sessionID,
        text: input.prompt,
        files: input.files,
      });

      const waitResolved = runtime.sessions.wait({ sessionID }).then(
        (): StreamOutcome => ({ kind: "wait" }),
        (): StreamOutcome => ({ kind: "wait" }),
      );

      let waitSettled = false;
      let executionSeen = false;
      let interrupted = false;
      let lastEventAt: number | undefined;
      let outcome: "completed" | "aborted" | "failed" | undefined;

      const decideEnd = (): "completed" | "aborted" | "failed" => {
        if ((input.signal?.aborted ?? false) || interrupted) return "aborted";
        if (executionSeen) {
          failure = new FoundryError({
            code: "RUN_FAILED",
            message: "runtime ended without a terminal execution event",
          });
          return "failed";
        }
        return "completed";
      };

      for (;;) {
        const racers: Array<Promise<StreamOutcome>> = [pending];
        if (!waitSettled) racers.push(waitResolved);
        if (deadline) racers.push(deadline);
        if (abortResolved) racers.push(abortResolved);

        const winner = await Promise.race(racers);

        if (winner.kind === "abort") {
          outcome = "aborted";
          break;
        }

        if (winner.kind === "wait") {
          waitSettled = true;
          if (!deadline) installDeadline(HINT_DEADLINE_MS, "hint");
          continue;
        }

        if (winner.kind === "deadline") {
          if (winner.stage === "hint") {
            if (executionSeen) {
              installDeadline(FINAL_DEADLINE_MS, "final");
            } else if (lastEventAt !== undefined && Date.now() - lastEventAt < HINT_DEADLINE_MS) {
              outcome = "completed";
              break;
            } else {
              installDeadline(FINAL_DEADLINE_MS, "final");
            }
            continue;
          }
          outcome = decideEnd();
          break;
        }

        if (winner.kind === "readError") throw winner.error;

        if (winner.result.done) {
          outcome = decideEnd();
          break;
        }

        pending = startRead();
        const raw = winner.result.value;
        const eventSession = raw.data?.sessionID;
        if (typeof eventSession === "string" && eventSession !== sessionID) continue;

        lastEventAt = Date.now();
        if (deadlineStage === "final") installDeadline(FINAL_DEADLINE_MS, "final");

        if (raw.type.startsWith("session.execution.")) {
          executionSeen = true;
          if (raw.type === "session.execution.succeeded") {
            outcome = "completed";
            break;
          }
          if (raw.type === "session.execution.interrupted") {
            interrupted = true;
            outcome = "aborted";
            break;
          }
          if (raw.type === "session.execution.failed") {
            const error = raw.data?.error;
            failure =
              error === undefined
                ? new FoundryError({ code: "RUN_FAILED", message: "Execution failed" })
                : classifyRunError(error);
            outcome = "failed";
            break;
          }
        }

        for (const event of translate(raw)) {
          if (event.type === "text.delta") deltas.push(event.text);
          yield event;
        }
      }

      aborted = outcome === "aborted";
    } catch (error) {
      aborted = input.signal?.aborted ?? false;
      if (!aborted) failure = classifyRunError(error);
    } finally {
      pendingRead?.catch(() => {});
      controller.abort();
      clearDeadline();
      detachAbort?.();
      input.signal?.removeEventListener("abort", relayAbort);
    }

    aborted = aborted || (input.signal?.aborted ?? false);

    if (failure) {
      yield { type: "run.failed", error: failure };
      return;
    }

    const result: RunResult = {
      runID,
      sessionID,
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
