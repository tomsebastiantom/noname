import { describe, expect, it } from "vitest";
import { adminShellNavConfig, adminShellNavLabels } from "./labels";
import { adminHomeSpec } from "./specs";

/**
 * Every admin surface the shell can render must be reachable from the nav, or it exists and nobody can open it.
 * `traces` had a layout, a route and labels but no nav item.
 */
const OBSERVABILITY_SURFACES = ["analytics", "flags", "replay", "traces"] as const;

type SeedNavItem = {
  id: string;
  href?: string;
  defaultExpanded?: boolean;
  children?: SeedNavItem[];
};

function linkHrefs(items: readonly SeedNavItem[]): string[] {
  return items.flatMap((item) => [
    ...(item.href ? [item.href] : []),
    ...linkHrefs(item.children ?? []),
  ]);
}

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
    const hrefs = linkHrefs([
      ...adminShellNavConfig.navItems,
      ...adminShellNavConfig.settingsItems,
      ...adminShellNavConfig.observabilityItems,
    ]);

    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("keeps navigation on the sidebar and groups extension panels", () => {
    // The extension declares its panel inside a collapsible group without a platform edit.
    expect(adminShellNavConfig.navItems).toContainEqual(
      expect.objectContaining({
        id: "orders_group",
        defaultExpanded: true,
        children: [{ id: "orders", href: "/admin/orders" }],
      }),
    );
    expect(adminShellNavLabels.nav).toMatchObject({
      orders_group: "Orders",
      orders: "All orders",
    });
    expect(adminShellNavLabels.nav).toHaveProperty("orders");

    const elements = adminHomeSpec.elements as Record<
      string,
      { type?: string; props?: Record<string, unknown> }
    >;
    expect(elements.home?.props).not.toHaveProperty("links");
    expect(elements.home?.props).not.toHaveProperty("linksConfig");
    expect(elements.home?.props).not.toHaveProperty("linksTitle");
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
