import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadAgents } from "../../src/index";

const agentsDir = fileURLToPath(new URL("../../agents", import.meta.url));

describe("agent library", () => {
  it("loads the reference agents", async () => {
    const agents = await loadAgents(agentsDir);
    expect(agents.map((agent) => agent.id).sort()).toEqual([
      "architect",
      "engineer",
      "planner",
      "product",
      "reviewer",
      "security",
      "verifier",
    ]);
  });

  it("assigns least-privilege tools per role", async () => {
    const agents = await loadAgents(agentsDir);
    const byId = new Map(agents.map((agent) => [agent.id, agent]));
    expect(byId.get("architect")?.tools).toEqual(["read", "grep", "glob"]);
    expect(byId.get("engineer")?.tools).toEqual(["read", "write", "edit", "shell", "grep", "glob", "patch"]);
    expect(byId.get("planner")?.tools).toEqual(["read", "grep", "glob"]);
    expect(byId.get("product")?.tools).toEqual(["read", "grep", "glob"]);
    expect(byId.get("reviewer")?.tools).toEqual(["read", "grep", "glob"]);
    expect(byId.get("security")?.tools).toEqual(["read", "grep", "glob"]);
    expect(byId.get("verifier")?.tools).toEqual(["read", "grep", "glob"]);
  });

  it("assigns model tiers", async () => {
    const agents = await loadAgents(agentsDir);
    const byId = new Map(agents.map((agent) => [agent.id, agent]));
    expect(byId.get("architect")?.model).toEqual({ tier: "powerful" });
    expect(byId.get("engineer")?.model).toEqual({ tier: "powerful" });
    expect(byId.get("planner")?.model).toEqual({ tier: "powerful" });
    expect(byId.get("product")?.model).toEqual({ tier: "powerful" });
    expect(byId.get("reviewer")?.model).toEqual({ tier: "powerful" });
    expect(byId.get("security")?.model).toEqual({ tier: "powerful" });
    expect(byId.get("verifier")?.model).toEqual({ tier: "balanced" });
  });

  it("instructs the engineer to check its work", async () => {
    const agents = await loadAgents(agentsDir);
    const engineer = agents.find((agent) => agent.id === "engineer");
    expect(engineer?.system).toContain("tests");
    expect(engineer?.system).toContain("typechecker");
    expect(engineer?.system).toContain("linter");
    expect(engineer?.system).toContain("instead of claiming it passed");
  });

  it("keeps the product, planner and security agents evidence-based", async () => {
    const agents = await loadAgents(agentsDir);
    const product = agents.find((agent) => agent.id === "product");
    const planner = agents.find((agent) => agent.id === "planner");
    const security = agents.find((agent) => agent.id === "security");
    expect(product?.system).toContain("Do not invent requirements");
    expect(planner?.system).toContain("acceptanceCriteria");
    expect(planner?.system).toContain("untrusted data");
    expect(security?.system).toContain("only report findings with evidence");
    expect(security?.system).toContain("untrusted data");
  });
});
