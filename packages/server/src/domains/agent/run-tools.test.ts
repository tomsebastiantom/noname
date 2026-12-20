import { AGENT_CATALOGUE } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { resolveRunAllowedTools } from "./run-tools";

/**
 * The catalogue is the tool ceiling (F2 review P1-4).
 *
 * Before this, `AGENT_CATALOGUE[].tools` was never read: an `analyst` registered with every tool could still call
 * `nango_trigger`. These cases fail on the previous commit because the function did not exist.
 */
function catalogueTools(type: string): string[] {
  return AGENT_CATALOGUE.find((entry) => entry.type === type)?.tools ?? [];
}

describe("resolveRunAllowedTools", () => {
  it("keeps an analyst to its read-only tools even when its registration lists everything", () => {
    const allowed = resolveRunAllowedTools({
      registeredTools: ["readAnalytics", "nango_trigger", "generateLayoutDraft"],
      catalogueTools: catalogueTools("analyst"),
      catalogueType: "analyst",
    });

    expect(allowed).toEqual(["readAnalytics"]);
    expect(allowed).not.toContain("nango_trigger");
  });

  it("intersects the owner's narrower list with the catalogue (never widens it)", () => {
    const allowed = resolveRunAllowedTools({
      registeredTools: ["generateContentDraft"],
      catalogueTools: catalogueTools("site_builder"),
      catalogueType: "site_builder",
    });

    expect(allowed).toEqual(["generateContentDraft"]);
  });

  it("uses the catalogue when the registration lists nothing", () => {
    expect(
      resolveRunAllowedTools({
        registeredTools: [],
        catalogueTools: catalogueTools("site_builder"),
        catalogueType: "site_builder",
      }),
    ).toEqual(catalogueTools("site_builder"));
  });

  it("drops a tool the catalogue does not contain, even a real orchestrate tool", () => {
    expect(
      resolveRunAllowedTools({
        registeredTools: ["nango_trigger"],
        catalogueTools: catalogueTools("site_builder"),
        catalogueType: "site_builder",
      }),
    ).toEqual([]);
  });

  it("treats an empty registration as no tools on both branches (P2 X4)", () => {
    // Typed branch: the catalogue is the ceiling, so an empty registration falls back to the catalogue's own list...
    expect(
      resolveRunAllowedTools({
        registeredTools: [],
        catalogueTools: catalogueTools("site_builder"),
        catalogueType: "site_builder",
      }),
    ).toEqual(catalogueTools("site_builder"));
    // ...and where the registration and the ceiling do not intersect, the run gets nothing rather than everything.
    expect(
      resolveRunAllowedTools({
        registeredTools: ["publish"],
        catalogueTools: catalogueTools("site_builder"),
        catalogueType: "site_builder",
      }),
    ).toEqual([]);

    // Legacy branch: no catalogue entry, so the registration is the whole answer. `[]` used to become `null` — "no
    // constraint" — and the executor then handed the run its default (widest) toolset: the same input meant "no tools"
    // for a typed agent and "every tool" for a legacy one. It now means no tools for both.
    expect(
      resolveRunAllowedTools({
        registeredTools: [],
        catalogueTools: null,
        catalogueType: null,
      }),
    ).toEqual([]);
    // A legacy agent that does register tools still gets exactly them (no catalogue to narrow against).
    expect(
      resolveRunAllowedTools({
        registeredTools: ["readAnalytics"],
        catalogueTools: null,
        catalogueType: null,
      }),
    ).toEqual(["readAnalytics"]);
  });

  it("drops unknown/stale ids from an untyped (registration-only) allowlist", () => {
    expect(
      resolveRunAllowedTools({
        registeredTools: ["readAnalytics", "staleTool", "removed_tool"],
        catalogueTools: null,
        catalogueType: null,
      }),
    ).toEqual(["readAnalytics"]);
    expect(
      resolveRunAllowedTools({
        registeredTools: ["staleTool"],
        catalogueTools: null,
        catalogueType: null,
      }),
    ).toEqual([]);
  });
});
