import { describe, expect, it } from "vitest";
import { adminShellNavConfig, adminShellNavLabels } from "./labels";

/**
 * Every admin surface the shell can render must be reachable from the nav, or it exists and nobody can open it.
 * `traces` had a layout, a route and labels but no nav item.
 */
const OBSERVABILITY_SURFACES = ["analytics", "flags", "replay", "traces"] as const;

describe("admin nav coverage", () => {
  it("links every observability surface", () => {
    const ids = adminShellNavConfig.observabilityItems.map((item) => item.id);

    expect(ids).toEqual(expect.arrayContaining([...OBSERVABILITY_SURFACES]));
  });

  it("labels every nav item", () => {
    for (const id of OBSERVABILITY_SURFACES) {
      expect(adminShellNavLabels.observability[id]).toBeTruthy();
    }
  });

  it("keeps hrefs unique across all sections", () => {
    const hrefs = [
      ...adminShellNavConfig.navItems,
      ...adminShellNavConfig.settingsItems,
      ...adminShellNavConfig.observabilityItems,
    ].map((item) => item.href);

    expect(new Set(hrefs).size).toBe(hrefs.length);
  });
});
