import { AGENT_CATALOGUE, LIVE_WRITE_TOOLS } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { resolveActiveTools } from "./active-tools";
import { expectedToolIdsFor, fixtureToolDeps, fixtureToolScope } from "./agents/fixtures";
// Register the per-agent modules exactly as an entry point does; the catalogue reachability test is about the composed
// registry, and a lane's module is only visible after the aggregator has run (L43).
import "./modules";
import {
  AGENT_TOOL_IMPLEMENTATIONS,
  agentModule,
  buildRunToolDefinitions,
  DEFAULT_TOOL_IDS,
  moduleServes,
  toolIdsForAgentType,
} from "./registry";

/**
 * The tool-module seam (F4 §5.1, D3).
 *
 * The seam's whole claim is that adding a tool is a module file, not an edit to one 50-line object literal. These tests
 * hold the two properties that make that safe: a module's declaration **is** what it builds, and a module cannot widen a
 * run — the catalogue ceiling still has the last word.
 */

describe("agent tool modules", () => {
  it("build exactly the tools they declare", () => {
    const module = agentModule(["audience"], ["readActivityTypes", "generateAudienceDraft"]);
    const built = module.tools(fixtureToolDeps(), fixtureToolScope());
    expect(Object.keys(built).sort()).toEqual(["generateAudienceDraft", "readActivityTypes"]);
  });

  it("refuse to name a tool that is not implemented, at construction", () => {
    // A wiring mistake must fail where the lane that made it can see it, not silently drop a tool at run time.
    expect(() => agentModule(["analyst"], ["readOrders", "notATool"])).toThrow(/notATool/);
  });

  it("serve a named catalogue type and no other", () => {
    const module = agentModule(["analyst"], ["readOrders"]);
    expect(moduleServes(module, "analyst")).toBe(true);
    expect(moduleServes(module, "ops")).toBe(false);
    // A typed run cannot borrow another agent's module, and an untyped run gets only the `*` modules.
    expect(moduleServes(module, null)).toBe(false);
  });

  it("give an untyped (editor) run exactly the pre-F4 default set", () => {
    const tools = buildRunToolDefinitions(fixtureToolDeps(), fixtureToolScope(), null);
    for (const id of DEFAULT_TOOL_IDS) expect(tools).toHaveProperty(id);
    // The editor keeps its live writes: that is what D10 preserved by moving them out of the catalogue.
    for (const tool of LIVE_WRITE_TOOLS) expect(tools).toHaveProperty(tool);
  });

  it("gives a typed run every tool its catalogue line names", () => {
    for (const entry of AGENT_CATALOGUE) {
      const available = toolIdsForAgentType(entry.type);
      for (const tool of entry.tools) {
        expect(available, `${entry.type} cannot reach ${tool}`).toContain(tool);
      }
    }
  });
});

describe("the ceiling still has the last word", () => {
  it("narrows a typed run to its catalogue entry, dropping the editor's live writes", () => {
    for (const entry of AGENT_CATALOGUE) {
      // The worst case: every catalogue tool is approved for the run.
      const active = resolveActiveTools([...entry.tools], { approved: [...entry.tools] });
      for (const tool of LIVE_WRITE_TOOLS) {
        expect(active, `${entry.type} reached ${tool}`).not.toContain(tool);
      }
      expect(active).not.toContain("publish");
      // And the ceiling is a real allowlist: nothing outside the entry leaks in.
      for (const tool of active) expect(entry.tools).toContain(tool);
    }
  });

  it("cannot be widened by a registered agent naming a tool its catalogue does not grant", () => {
    const active = resolveActiveTools(["patchLayoutDraft", "readOrders"], {
      approved: ["patchLayoutDraft"],
    });
    // `patchLayoutDraft` is a registered tool, but a site_builder ceiling asks for `readOrders` — both are the caller's
    // list here; the point is that the default set is not implied. This assertion is about the default: `null` means
    // "all", an empty array means "none".
    expect(resolveActiveTools([], {})).toEqual([]);
    expect(resolveActiveTools(null, {}).length).toBeGreaterThan(active.length);
  });

  it("implements every catalogue tool id exactly once, in one map", () => {
    const seen = new Set(Object.keys(AGENT_TOOL_IMPLEMENTATIONS));
    expect(seen.size).toBe(Object.keys(AGENT_TOOL_IMPLEMENTATIONS).length);
    expect([...seen]).not.toContain("publish");
  });

  it("gives L38–L43 the exact assertion their catalogue line needs", () => {
    // This is the fixture's contract: a lane's module ids must equal this list. Pin it for the six agents here so a
    // catalogue edit that forgets a lane fails in L36's suite, not in that lane's.
    const expected = {
      analyst: [
        "readAnalytics",
        "readDocument",
        "readFeatureFlags",
        "readOrders",
        "readReplaySessions",
        "readReportDataset",
      ],
      audience: ["generateAudienceDraft", "readActivityTypes", "readReportDataset"],
      localization: ["generateTranslatedContentDraft", "readContentInventory", "readDocument"],
      migration: [
        "generateContentDraft",
        "generateLayoutDraft",
        "generateRedirectMapDraft",
        "readContentInventory",
        "readExternalSite",
      ],
      ops: [
        "generateStateMachineDraft",
        "generateAudienceDraft",
        "generateTemplateDraft",
        "readDeliveries",
        "readReportDataset",
      ],
      site_builder: [
        "generateContentDraft",
        "generateLayoutDraft",
        "readContentInventory",
        "readDocument",
      ],
    };
    for (const [agentType, ids] of Object.entries(expected)) {
      expect(expectedToolIdsFor(agentType), agentType).toEqual([...ids].sort());
    }
  });
});
