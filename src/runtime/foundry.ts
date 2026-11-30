import type { FoundryConfig } from "../config/config";
import type { AgentDescriptor } from "../descriptors/agent";
import { resolveModel } from "../descriptors/model";
import { buildBridgePlan, validateToolReferences } from "../bridge/plan";
import { createBridgePlugin } from "../bridge/plugin";
import { loadAgents } from "../loader/loadAgents";
import { FoundryError, normalizeError } from "./errors";
import { createEventTranslator, type FoundryEvent, type RunInput, type RunResult } from "./events";
import { createHost, type Host } from "./runtime";
import { newID } from "./ids";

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
    const runID = newID("run");
    const model = resolveModel(descriptor.model, plan.policy);

    let runtime: Host;
    let sessionID: string;
    try {
      runtime = await ensureHost();
      sessionID = input.sessionID
        ? input.sessionID
        : (
            await runtime.sessions.create({
              location: { directory: input.directory ?? process.cwd() },
            })
          ).id;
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

    try {
      await runtime.sessions.prompt({
        sessionID,
        text: input.prompt,
        files: input.files,
      });

      const iterator = runtime.events.subscribe({ signal: input.signal })[Symbol.asyncIterator]();
      const completion = runtime.sessions.wait({ sessionID }).then(() => "done" as const);
      const translate = createEventTranslator();

      for (;;) {
        const next = await Promise.race([
          iterator.next().then((result) => ({ kind: "event" as const, result })),
          completion.then(() => ({ kind: "done" as const })),
        ]);
        if (next.kind === "done") {
          await iterator.return?.(undefined);
          break;
        }
        if (next.result.done) break;
        const raw = next.result.value;
        const eventSession = raw.data?.sessionID;
        if (typeof eventSession === "string" && eventSession !== sessionID) continue;
        for (const event of translate(raw)) {
          if (event.type === "text.delta") deltas.push(event.text);
          yield event;
        }
      }
    } catch (error) {
      aborted = input.signal?.aborted ?? false;
      if (!aborted) failure = normalizeError(error, "RUN_FAILED");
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
