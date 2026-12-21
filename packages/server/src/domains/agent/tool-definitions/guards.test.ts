import { APPROVAL_GUARDED_TOOLS, agentToolEffect } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { requiresHumanApproval } from "../tool-guards";
import { ORCHESTRATE_TOOL_IDS, resolveActiveTools } from "./active-tools";

describe("resolveActiveTools", () => {
  it("exposes every implemented tool when allowedTools is null", () => {
    // AR-AA1: guarded effects are offered within the actor ceiling; only a concrete call pauses.
    expect(resolveActiveTools(null)).toEqual([...ORCHESTRATE_TOOL_IDS]);
  });

  it("no longer hides proposals behind an allowlist approval", () => {
    expect(resolveActiveTools(null)).toContain("generateLayoutDraft");
    expect(resolveActiveTools(null)).toContain("readDocument");
    expect(requiresHumanApproval("generateLayoutDraft")).toBe(false);
    expect(agentToolEffect("generateLayoutDraft")).toBe("propose");
  });

  it("keeps real effects in the offered set and guarded", () => {
    const guarded = APPROVAL_GUARDED_TOOLS.filter((tool) => ORCHESTRATE_TOOL_IDS.includes(tool));
    expect(guarded.sort()).toEqual(["nango_trigger", "patchLayoutDraft", "updateDraftField"]);
    for (const tool of guarded) {
      expect(resolveActiveTools([tool])).toEqual([tool]);
      expect(requiresHumanApproval(tool)).toBe(true);
    }
  });

  it("never exposes denied tools such as publish", () => {
    expect(resolveActiveTools(["publish"])).toEqual([]);
    expect(resolveActiveTools(["readAnalytics", "publish", "generateLayoutDraft"])).toEqual([
      "readAnalytics",
      "generateLayoutDraft",
    ]);
  });

  it("treats an empty allowlist as no tools, not as 'use the default set'", () => {
    expect(resolveActiveTools([])).toEqual([]);
    expect(resolveActiveTools([])).not.toContain("readAnalytics");
    expect(resolveActiveTools(null)).toHaveLength(ORCHESTRATE_TOOL_IDS.length);
  });

  it("ignores unknown tool names", () => {
    expect(resolveActiveTools(["readAnalytics", "unknownTool"])).toEqual(["readAnalytics"]);
  });
});
