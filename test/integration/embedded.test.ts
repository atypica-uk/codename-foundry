import { describe, expect, it } from "vitest";
import { defineAgent } from "../../src/descriptors/agent";
import type { FoundryEvent } from "../../src/runtime/events";
import { createFoundry, type Foundry } from "../../src/runtime/foundry";
import { integrationEnabled } from "./env";

const enabled = integrationEnabled();
const describeIntegration = enabled ? describe : describe.skip;

const MODEL = "deepseek/deepseek-v4.1-flash";

const modelPolicy = {
  tiers: {
    fast: { providerID: "openrouter", modelID: MODEL },
    balanced: { providerID: "openrouter", modelID: MODEL },
    powerful: { providerID: "openrouter", modelID: MODEL },
  },
  defaultTier: "balanced" as const,
};

async function collect(foundry: Foundry, agentID: string, prompt: string): Promise<FoundryEvent[]> {
  const events: FoundryEvent[] = [];
  for await (const event of foundry.stream(agentID, { prompt })) {
    events.push(event);
  }
  return events;
}

describeIntegration("embedded OpenCode host (integration)", () => {
  it("runs an agent end-to-end and streams the model output", async () => {
    const agent = defineAgent({
      id: "echo",
      description: "Replies with exactly the text the user requests",
      system: "Reply with exactly the text the user asks for, and nothing else.",
    });
    const foundry = await createFoundry({ modelPolicy, agents: [agent] });
    try {
      const events = await collect(foundry, "echo", "Reply with exactly: PONG");

      expect(events[0].type).toBe("run.started");
      const deltas = events.filter((e) => e.type === "text.delta").map((e) => e.text);
      expect(deltas.join("").toUpperCase()).toContain("PONG");

      const last = events.at(-1);
      expect(last?.type).toBe("run.completed");
      if (last?.type === "run.completed") {
        expect(last.result.status).toBe("completed");
        expect(last.result.output.toUpperCase()).toContain("PONG");
        expect(last.result.sessionID).toMatch(/^ses_/);
      }
    } finally {
      await foundry.close();
    }
  });

  it("does not offer tools to an agent scoped to none", async () => {
    const agent = defineAgent({
      id: "locked",
      description: "An agent with no tools",
      system: "You have no tools. If asked to run a command, say you cannot.",
      tools: [],
    });
    const foundry = await createFoundry({ modelPolicy, agents: [agent] });
    try {
      const events = await collect(
        foundry,
        "locked",
        "Run the shell command `echo hi` and tell me its output.",
      );

      expect(events.at(-1)?.type).toBe("run.completed");
      const toolEvents = events.filter(
        (e) => e.type === "tool.started" || e.type === "tool.completed",
      );
      expect(toolEvents).toHaveLength(0);
    } finally {
      await foundry.close();
    }
  });
});
