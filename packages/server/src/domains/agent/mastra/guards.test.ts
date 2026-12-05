import { describe, expect, it } from "vitest";
import { ORCHESTRATE_TOOL_IDS, requiresHumanApproval, resolveActiveTools } from "./guards";

describe("resolveActiveTools", () => {
  it("exposes only the tools that need no approval when allowedTools is empty", () => {
    // SRV-EX-08: the human_approval tools used to be exposed like any other — a gate that gated nothing.
    // F2 review P1-4: `nango_trigger` is approval-guarded now (an OAuth action is a side effect, not a read).
    expect(resolveActiveTools(null)).toEqual([
      "readAnalytics",
      "readDocument",
      "listFolderDocuments",
    ]);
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
    const guarded = ORCHESTRATE_TOOL_IDS.filter((name) => requiresHumanApproval(name));
    expect(guarded).toHaveLength(6);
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
    expect(resolveActiveTools(null)).toHaveLength(3);
  });

  it("ignores unknown tool names", () => {
    expect(resolveActiveTools(["readAnalytics", "unknownTool"])).toEqual(["readAnalytics"]);
  });
});
