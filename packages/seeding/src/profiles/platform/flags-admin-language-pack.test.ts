import { featureFlagsAdminLabels } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import { loadAdminLanguagePacks } from "./admin-language-pack-seed";

describe("fr-CA feature flags panel pack", () => {
  it("translates every flat flag label without stale or missing keys", () => {
    const pack = loadAdminLanguagePacks().find((candidate) => candidate.locale === "fr-CA");
    expect(pack).toBeDefined();
    const flags = pack?.panels?.["admin_panel.admin_flags"]?.flagsAdmin;
    expect(flags).toBeDefined();
    const expectedKeys = ["title", "description", ...Object.keys(featureFlagsAdminLabels)].sort();
    expect(Object.keys(flags ?? {}).sort()).toEqual(expectedKeys);
    for (const key of expectedKeys) {
      expect(String(flags?.[key] ?? "").trim(), `flagsAdmin.${key}`).not.toBe("");
    }
    expect(flags?.ruleTitleTemplate).toContain("{index}");
    expect(flags?.matchedRuleTemplate).toContain("{index}");
    expect(flags?.reasonTargetingRuleTemplate).toContain("{index}");
    expect(flags?.archiveConfirmTemplate).toContain("{key}");
  });
});
