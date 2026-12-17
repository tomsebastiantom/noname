import { describe, expect, it } from "vitest";
import { LAYOUT_CATALOGUE, layoutEntry } from "./index";
import { adminHomeSpec, adminShellSpec } from "./specs";

describe("admin navigation is no longer a static product catalogue", () => {
  it("has no admin layout entry, path or nav list left in the catalogue", () => {
    const adminEntries = LAYOUT_CATALOGUE.filter((entry) => entry.key.startsWith("admin_"));
    expect(adminEntries.map((entry) => entry.key).sort()).toEqual(["admin_shell"]);
    for (const entry of LAYOUT_CATALOGUE) {
      for (const path of entry.paths ?? []) {
        expect(path.path.startsWith("/admin")).toBe(false);
      }
    }
    expect(layoutEntry("admin_home")).toBeUndefined();
    expect(layoutEntry("admin_routes")).toBeUndefined();
    expect(layoutEntry("admin_orders")).toBeUndefined();
  });

  it("ships an empty shell nav so no static path can be rendered as a fallback", () => {
    const elements = adminShellSpec.elements as Record<
      string,
      { type?: string; props?: Record<string, unknown> }
    >;
    const props = elements.shell?.props ?? {};
    expect(props.navItems).toEqual([]);
    expect(props.settingsItems).toEqual([]);
    expect(props.observabilityItems).toEqual([]);
    expect(props.accountItems).toEqual([]);
    expect(props.nav).toEqual({});
    expect(props.settings).toEqual({});
    expect(props.observability).toEqual({});
  });

  it("keeps the admin home spec as seed data with its overview mount and flat labels", () => {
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
