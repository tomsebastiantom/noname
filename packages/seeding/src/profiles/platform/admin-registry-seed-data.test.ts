import { featureFlagsAdminLabels } from "@noname/layout-defaults";
import { adminFlagsSpec } from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";
import { ADMIN_PANEL_SEEDS, ADMIN_ROUTE_SEEDS } from "./admin-registry-seed-data";

describe("admin route icon seeds", () => {
  it("gives every nav route an icon so the collapsible rail can render it", () => {
    const missing = ADMIN_ROUTE_SEEDS.filter((seed) => seed.nav && !seed.icon).map(
      (seed) => seed.key,
    );
    expect(missing).toEqual([]);
  });
});

describe("personal notification settings route guard", () => {
  it("targets the existing account route and does not add /admin/notifications", () => {
    const paths = ADMIN_ROUTE_SEEDS.map((seed) => seed.path);
    expect(paths).toContain("/admin/settings/account");
    expect(paths).not.toContain("/admin/notifications");
  });
});

describe("account routes", () => {
  it("keeps My account out of the sidebar on both surfaces", () => {
    for (const path of ["/admin/settings/account", "/admin/platform/account"]) {
      const seed = ADMIN_ROUTE_SEEDS.find((candidate) => candidate.path === path);
      expect(seed, path).toBeDefined();
      expect(seed?.profileMenu, path).toBe(true);
    }
    const alias = ADMIN_ROUTE_SEEDS.find(
      (candidate) => candidate.path === "/admin/settings/security",
    );
    expect(alias?.nav).toBe(false);
  });
});

describe("feature flags panel seed parity", () => {
  it("seeds FeatureFlagsAdmin from adminFlagsSpec with every flat label", () => {
    const seed = ADMIN_PANEL_SEEDS.find((panel) => panel.seedKey === "admin_panel.admin_flags");
    expect(seed).toBeDefined();
    expect(seed?.spec).toEqual(adminFlagsSpec);

    const elements = (
      adminFlagsSpec as {
        elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }>;
      }
    ).elements;
    const panel = Object.values(elements ?? {}).find(
      (element) => element.type === "FeatureFlagsAdmin",
    );
    expect(panel).toBeDefined();
    // The panel's title/description are shell-owned page chrome (still seeded by panelProps);
    // the component renders neither of them itself.
    const expectedKeys = ["title", "description", ...Object.keys(featureFlagsAdminLabels)].sort();
    expect(Object.keys(panel?.props ?? {}).sort()).toEqual(expectedKeys);
    expect(panel?.props).toMatchObject({
      title: "Feature flags",
      ...featureFlagsAdminLabels,
    });
  });
});
