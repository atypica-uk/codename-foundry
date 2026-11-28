import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseFrontmatter } from "../../src/loader/frontmatter";
import { loadAgents, parseAgentFile } from "../../src/loader/loadAgents";
import { FoundryError } from "../../src/runtime/errors";

const agentFile = `---
id: architect
description: Turns an idea into a design plan
model: { tier: powerful }
tools: [read, grep]
mode: primary
---

You are the Architect.
`;

describe("parseFrontmatter", () => {
  it("splits YAML frontmatter from the body", () => {
    const { data, content } = parseFrontmatter(agentFile);
    expect(data.id).toBe("architect");
    expect(data.tools).toEqual(["read", "grep"]);
    expect(content.trim()).toBe("You are the Architect.");
  });

  it("returns empty data when there is no frontmatter", () => {
    const { data, content } = parseFrontmatter("just body");
    expect(data).toEqual({});
    expect(content).toBe("just body");
  });
});

describe("parseAgentFile", () => {
  it("produces an AgentDescriptor with system from the body", () => {
    const agent = parseAgentFile(agentFile);
    expect(agent.id).toBe("architect");
    expect(agent.system).toBe("You are the Architect.");
    expect(agent.model).toEqual({ tier: "powerful" });
  });

  it("preserves FoundryError code when an agent is malformed", () => {
    const malformed = "---\nid: Bad ID!\ndescription: d\n---\nSystem\n";
    try {
      parseAgentFile(malformed, "bad.md");
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(FoundryError);
      expect((error as FoundryError).code).toBe("INVALID_DESCRIPTOR");
    }
  });
});

describe("loadAgents", () => {
  it("loads and sorts markdown agent files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "foundry-agents-"));
    await writeFile(join(dir, "b.md"), "---\nid: beta\ndescription: B\n---\nSystem B\n");
    await writeFile(join(dir, "a.md"), "---\nid: alpha\ndescription: A\n---\nSystem A\n");
    await writeFile(join(dir, "ignore.txt"), "not an agent");

    const agents = await loadAgents(dir);
    expect(agents.map((a) => a.id)).toEqual(["alpha", "beta"]);
  });
});
