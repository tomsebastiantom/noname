import { APPROVAL_GUARDED_TOOLS } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { requiresHumanApproval } from "../tool-guards";
import { ORCHESTRATE_TOOL_IDS, resolveActiveTools } from "./active-tools";

/** The auto tools, derived from the registry rather than restated: F4 made the registered set grow. */
const AUTO_TOOL_IDS = ORCHESTRATE_TOOL_IDS.filter((name) => !requiresHumanApproval(name));

describe("resolveActiveTools", () => {
  it("exposes only the tools that need no approval when allowedTools is null", () => {
    // SRV-EX-08: the human_approval tools used to be exposed like any other — a gate that gated nothing.
    // `null` means "not constrained by a caller list", so the answer is every tool a person need not decide about.
    expect(resolveActiveTools(null)).toEqual(AUTO_TOOL_IDS);
    for (const tool of resolveActiveTools(null)) {
      expect(requiresHumanApproval(tool)).toBe(false);
    }
  });

  it("adds an approval-guarded tool only when that tool was approved", () => {
    expect(resolveActiveTools(null, { approved: ["generateLayoutDraft"] })).toContain(
      "generateLayoutDraft",
    );
    expect(resolveActiveTools(null, { approved: ["generateLayoutDraft"] })).not.toContain(
      "patchLayoutDraft",
    );
    expect(resolveActiveTools(null)).not.toContain("generateLayoutDraft");
  });

  it("keeps every approval-guarded tool behind its own approval, not one for all", () => {
    // Derived from the contract's guard table: every `human_approval` tool that is actually registered. A tool in the
    // table but not in the registry is a drift the registration test owns; this one is about the gate's granularity.
    const guarded = APPROVAL_GUARDED_TOOLS.filter((tool) => ORCHESTRATE_TOOL_IDS.includes(tool));
    expect(guarded.length).toBeGreaterThanOrEqual(10);
    for (const tool of guarded) {
      expect(resolveActiveTools(null, { approved: [tool] })).toContain(tool);
      for (const other of guarded.filter((name) => name !== tool)) {
        expect(resolveActiveTools(null, { approved: [tool] })).not.toContain(other);
      }
    }
  });

  it("never exposes a denied tool even when it was approved", () => {
    expect(resolveActiveTools(["publish"], { approved: ["publish"] })).toEqual([]);
  });

  it("never exposes denied tools such as publish", () => {
    // generateLayoutDraft is approval-guarded now, so it is not exposed by listing alone.
    expect(resolveActiveTools(["readAnalytics", "publish", "generateLayoutDraft"])).toEqual([
      "readAnalytics",
    ]);
  });

  it("treats an empty allowlist as no tools, not as 'use the default set'", () => {
    // Round-2 review P1-2: `allowedTools?.length ? … : all` collapsed a catalogue ceiling of "nothing" into every
    // default tool. `null` still means "not constrained".
    expect(resolveActiveTools([])).toEqual([]);
    expect(resolveActiveTools([])).not.toContain("readAnalytics");
    expect(resolveActiveTools(null)).toHaveLength(AUTO_TOOL_IDS.length);
  });

  it("ignores unknown tool names", () => {
    expect(resolveActiveTools(["readAnalytics", "unknownTool"])).toEqual(["readAnalytics"]);
  });
});
