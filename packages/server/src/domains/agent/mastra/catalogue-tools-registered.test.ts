import { AGENT_CATALOGUE, AGENT_CATALOGUE_TOOL_IDS, AGENT_TOOL_GUARDS } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import {
  AGENT_TOOL_MODULES,
  moduleServes,
  REGISTERED_AGENT_TOOL_IDS,
  toolIdsForAgentType,
} from "./tools/registry";

/**
 * The registration drift test (F4 §5.2/§13 item 2): the catalogue is a declaration, so something must check it against
 * what is actually registered.
 *
 * The plan allows this test to be red on a lane branch and green only at F4 exit, because the six agent lanes add their
 * tools one at a time. Red is not useful on a branch, though: a lane cannot tell "not landed yet" from "typo". So the
 * one tool the plan assigns to a later lane is listed in {@link PENDING_CATALOGUE_TOOLS} with its owner, and this test
 * pins the *difference* exactly — both directions. A tool that lands must be removed from this list, and a tool that
 * disappears makes the list wrong. At F4 exit the list is empty and the assertion becomes "every catalogue tool is
 * registered".
 *
 * `readExternalSite` is L43's (plan §12.4): it is a bounded fetch through the tenant's connected binding
 * (`integrations.service.call`), which needs the migration agent's walk to be meaningful. L36 lands the catalogue line
 * so the gap is visible, and the tool itself in L43.
 */
const PENDING_CATALOGUE_TOOLS: Record<string, string> = {
  readExternalSite: "L43 (migration agent): bounded fetch through the tenant's connected binding",
};

describe("catalogue tools are registered", () => {
  it("implements every catalogue tool, except the explicitly pending ones", () => {
    const catalogue = AGENT_CATALOGUE_TOOL_IDS;
    const missing = catalogue.filter(
      (tool) => !REGISTERED_AGENT_TOOL_IDS.includes(tool) && !(tool in PENDING_CATALOGUE_TOOLS),
    );
    expect(missing).toEqual([]);
  });

  it("keeps the pending list exactly equal to the gap it describes", () => {
    // Both directions: a stale entry (the tool landed) fails here, so L43 cannot leave the list behind and no later
    // lane can add a name to it to silence a failure.
    const actuallyMissing = AGENT_CATALOGUE_TOOL_IDS.filter(
      (tool) => !REGISTERED_AGENT_TOOL_IDS.includes(tool),
    );
    expect(actuallyMissing.sort()).toEqual(Object.keys(PENDING_CATALOGUE_TOOLS).sort());
  });

  it("gives every implemented and every catalogue tool a guard", () => {
    // A tool with no entry in the guard table is a tool the executor treats as `auto` by omission — the exact shape of
    // the bug where five `human_approval` tools ran like any other.
    const unguarded = [...REGISTERED_AGENT_TOOL_IDS, ...AGENT_CATALOGUE_TOOL_IDS].filter(
      (tool) => !(tool in AGENT_TOOL_GUARDS),
    );
    expect([...new Set(unguarded)]).toEqual([]);
  });

  it("guards every propose tool as human_approval and every read tool as auto", () => {
    for (const entry of AGENT_CATALOGUE) {
      for (const tool of entry.tools) {
        if (tool in PENDING_CATALOGUE_TOOLS) continue;
        const guard = AGENT_TOOL_GUARDS[tool];
        const proposes = entry.draftKinds.length > 0 && tool.startsWith("generate");
        // A propose tool needs one approval row per run; a read tool never does.
        expect({ tool, guard }).toEqual({ tool, guard: proposes ? "human_approval" : "auto" });
      }
    }
  });

  it("reaches every catalogue line from a module, so the ceiling has something to narrow", () => {
    for (const entry of AGENT_CATALOGUE) {
      const available = toolIdsForAgentType(entry.type);
      for (const tool of entry.tools) {
        if (tool in PENDING_CATALOGUE_TOOLS) continue;
        expect(available, `${entry.type} cannot reach ${tool}`).toContain(tool);
      }
    }
  });

  it("serves the shared modules to typed and untyped runs, and per-agent modules to their own type only", () => {
    const shared = AGENT_TOOL_MODULES.filter((module) => module.forAgentTypes.includes("*"));
    expect(shared.length).toBeGreaterThan(0);
    // A module that serves a named type must not serve another type: that is how a lane's file stays its catalogue line.
    for (const module of AGENT_TOOL_MODULES) {
      for (const type of module.forAgentTypes) {
        if (type === "*") continue;
        expect(moduleServes(module, type)).toBe(true);
        expect(moduleServes(module, `not-${type}`)).toBe(false);
      }
    }
  });
});
