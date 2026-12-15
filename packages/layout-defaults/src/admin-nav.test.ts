import { describe, expect, it } from "vitest";
import {
  adminHomeLinkConfig,
  adminHomeLinkLabels,
  adminShellNavConfig,
  adminShellNavLabels,
} from "./labels";
import { adminHomeSpec } from "./specs";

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

  it("derives every overview quick link from the sidebar it mirrors", () => {
    const sidebar = [
      ...adminShellNavConfig.navItems,
      ...adminShellNavConfig.settingsItems,
      ...adminShellNavConfig.observabilityItems,
      ...adminShellNavConfig.accountItems,
    ].filter((item) => item.id !== "home");

    expect(adminHomeLinkConfig.map((link) => link.id)).toEqual(sidebar.map((item) => item.id));
    for (const item of sidebar) {
      const label = adminHomeLinkLabels[item.id];
      expect(label, `${item.id} has a quick-link label`).toBeDefined();
      expect(label?.label).toBeTruthy();
      expect(label?.description).toBeTruthy();
    }
    // The commerce extension's panel joins the sidebar and the overview without a platform edit.
    expect(adminHomeLinkConfig).toContainEqual({ id: "orders", href: "/admin/orders" });
  });

  it("loads the overview on mount and ships its attention labels as flat props", () => {
    const elements = adminHomeSpec.elements as Record<
      string,
      { type?: string; props?: Record<string, unknown>; children?: string[] }
    >;
    expect(elements.loadOverview).toMatchObject({
      type: "MountAction",
      props: { action: "loadAdminOverview" },
    });
    expect(elements.home?.type).toBe("AdminHome");
    expect(elements.home?.props?.itemLabels).toMatchObject({
      orders_paid: { label: expect.any(String), description: expect.any(String) },
      deliveries_failed: { label: expect.any(String), description: expect.any(String) },
    });
    expect(elements.home?.props?.statusComponents).toMatchObject({
      database: "Database",
      event_bus: "Event bus",
      analytics: "Analytics",
    });
  });
});
