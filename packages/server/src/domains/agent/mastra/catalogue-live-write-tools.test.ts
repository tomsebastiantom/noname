import { AGENT_CATALOGUE, LIVE_WRITE_TOOLS } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { DEFAULT_TOOL_IDS } from "./tools/registry";

/**
 * The D10 drift test (F4 §5.2/§13 item 2): a typed agent's ceiling contains only read and propose tools.
 *
 * On the parent, `site_builder` listed `patchLayoutDraft` — a **live** editor write. It was approval-guarded, but the
 * approval is per run, not per write, so a typed authoring agent held a path around the draft invariant: one decision
 * bought unlimited live writes for that run. This test is the mechanical statement that no catalogue entry does that
 * again, in either direction:
 *
 * - no entry names a live-write tool;
 * - the tools that *are* live writes stay on the untyped/default path the editor uses, so removing them from the
 *   catalogue did not quietly remove the editor's ability to patch the page it is looking at.
 */
describe("catalogue live-write tools (D10)", () => {
  it("no catalogue entry names a live-write tool", () => {
    const offenders = AGENT_CATALOGUE.flatMap((entry) =>
      entry.tools
        .filter((tool) => (LIVE_WRITE_TOOLS as readonly string[]).includes(tool))
        .map((tool) => `${entry.type}: ${tool}`),
    );
    expect(offenders).toEqual([]);
  });

  it("every catalogue entry names its tools, and the analyst proposes nothing", () => {
    // An empty `tools` list would be a run with no tools (the executor reads it as "none", not "the default set"), so
    // no entry may be empty — and the analyst's emptiness is in `draftKinds`, which is a value, not a missing field.
    for (const entry of AGENT_CATALOGUE) expect(entry.tools.length).toBeGreaterThan(0);
    const analyst = AGENT_CATALOGUE.find((entry) => entry.type === "analyst");
    expect(analyst?.draftKinds).toEqual([]);
  });

  it("keeps both live-write tools on the untyped/editor default path", () => {
    // The editor is an *untyped* run: it gets the default module, not a catalogue entry. If this fails, D10 removed the
    // editor's ability to patch the open page along with the catalogue's second write path.
    for (const tool of LIVE_WRITE_TOOLS) {
      expect(DEFAULT_TOOL_IDS as readonly string[]).toContain(tool);
    }
  });

  it("denies publish for everyone, including untyped runs", () => {
    const everyTool = new Set(AGENT_CATALOGUE.flatMap((entry) => entry.tools));
    expect(everyTool.has("publish")).toBe(false);
    expect(DEFAULT_TOOL_IDS as readonly string[]).not.toContain("publish");
  });
});
