import { AGENT_CATALOGUE } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import "../tool-definitions/modules";
import { fixtureToolDeps, fixtureToolScope } from "../tool-definitions/agents/fixtures";
import { toolIdsForAgentType } from "../tool-definitions/registry";
import { createNativeTools } from "./tools";

/**
 * AR-C2a coverage: every catalogue agent type and the untyped run can be served by native tools
 * built from the framework-neutral definitions, with the exact allowlist each run receives.
 */
describe("native tool coverage for every agent type", () => {
  for (const entry of AGENT_CATALOGUE) {
    it(`builds every ${entry.type} catalogue tool without unsupported ids`, () => {
      const deps = fixtureToolDeps();
      const scope = fixtureToolScope({ agentType: entry.type });
      const toolset = createNativeTools({
        deps,
        scope,
        invocation: deps.capabilities,
        agentType: entry.type,
        allowedTools: [...entry.tools],
      });
      expect(toolset.unsupportedTools).toEqual([]);
      expect(toolset.tools.map((tool) => tool.name).sort()).toEqual([...entry.tools].sort());
      for (const tool of toolset.tools) {
        expect(tool.description.length, tool.name).toBeGreaterThan(0);
        expect(tool.inputSchema, tool.name).toMatchObject({ type: "object" });
      }
    });
  }

  it("serves the untyped run's whole module union, including the editor live writes", () => {
    const deps = fixtureToolDeps();
    const scope = fixtureToolScope();
    const ids = toolIdsForAgentType(null);
    const toolset = createNativeTools({
      deps,
      scope,
      invocation: deps.capabilities,
      agentType: null,
      allowedTools: ids,
    });
    expect(toolset.unsupportedTools).toEqual([]);
    expect(toolset.tools.map((tool) => tool.name).sort()).toEqual(ids);
    for (const name of ["patchLayoutDraft", "updateDraftField", "nango_trigger"]) {
      expect(toolset.tools.map((tool) => tool.name)).toContain(name);
    }
  });

  it("keeps capability-derived tools marked for the run-authority snapshot", () => {
    const deps = fixtureToolDeps();
    const scope = fixtureToolScope({ agentType: "site_builder" });
    const toolset = createNativeTools({
      deps,
      scope,
      invocation: deps.capabilities,
      agentType: "site_builder",
      allowedTools: ["readDocument", "generateLayoutDraft", "readAnalytics"],
    });
    expect([...toolset.capabilityTools].sort()).toEqual(["generateLayoutDraft", "readDocument"]);
    expect(toolset.capabilityNames).toEqual(["documents.layout.propose", "documents.read"]);
  });
});
