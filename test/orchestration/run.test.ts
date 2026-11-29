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

  it("fails when a step's stream ends without a terminal result", async () => {
    const { foundry } = fakeFoundry({ "agent-a": [{ type: "text.delta", text: "partial" }] });
    const workflow = defineWorkflow({
      id: "w",
      steps: [{ id: "a", agent: "agent-a", produces: { name: "one" }, prompt: () => "a" }],
    });
    await expect(runWorkflow(foundry, workflow, { prompt: "go" })).rejects.toMatchObject({
      code: "RUN_FAILED",
    });
  });
});
