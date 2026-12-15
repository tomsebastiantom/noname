import { COMMERCE_PERMISSION_KEYS } from "@noname/verticals/commerce/manifest";
import { describe, expect, it } from "vitest";
import {
  extensionAdminNavIdsNotInstalled,
  extensionAdminNavItems,
  extensionAdminNavLabels,
  extensionAdminPanelEntries,
  extensionAdminPermissionReferences,
  extensionAdminPermissionRules,
  extensionOverviewProbeLabels,
  extensionOverviewProbes,
} from "./admin-panels";
import { commerceComponentSchemas } from "./commerce/catalog-schemas";

describe("extension admin panel contributions", () => {
  it("declares the commerce orders panel with its own route, nav, spec and permission", () => {
    const entry = extensionAdminPanelEntries().find(({ panel }) => panel.key === "admin_orders");
    expect(entry?.extension).toBe("commerce");
    expect(entry?.panel.component).toBe("OrdersAdmin");
    expect(entry?.panel.path).toBe("/admin/orders");
    expect(entry?.panel.nav?.id).toBe("orders");
    expect(entry?.panel.permission).toEqual({
      all: [COMMERCE_PERMISSION_KEYS.ORDERS_VIEW],
    });
    expect(entry?.panel.spec.elements).toHaveProperty("ordersAdmin");
    // The spec names a component the extension's own catalog schema declares.
    expect(commerceComponentSchemas).toHaveProperty("OrdersAdmin");
  });

  it("derives nav items, labels and permission tables from the declaration", () => {
    expect(extensionAdminNavItems("nav")).toContainEqual({
      id: "orders",
      href: "/admin/orders",
    });
    expect(extensionAdminNavLabels("nav")).toMatchObject({ orders: "Orders" });
    const rules = extensionAdminPermissionRules();
    expect(rules.components.OrdersAdmin).toEqual({
      all: [COMMERCE_PERMISSION_KEYS.ORDERS_VIEW],
    });
    expect(rules.routes.orders).toEqual({ all: [COMMERCE_PERMISSION_KEYS.ORDERS_VIEW] });
    expect(extensionAdminPermissionReferences()).toContain(COMMERCE_PERMISSION_KEYS.ORDERS_VIEW);
  });

  it("hides the panels of an extension the org has not installed", () => {
    expect(extensionAdminNavIdsNotInstalled([])).toContain("orders");
    expect(extensionAdminNavIdsNotInstalled(["commerce"])).toEqual([]);
  });

  it("declares overview attention probes with labels", () => {
    const probes = extensionOverviewProbes();
    expect(probes.map((probe) => probe.id)).toEqual(
      expect.arrayContaining(["orders_paid", "orders_refund_pending"]),
    );
    expect(probes.every((probe) => probe.extension === "commerce")).toBe(true);
    expect(extensionOverviewProbeLabels().orders_paid?.label).toBeTruthy();
    expect(extensionOverviewProbeLabels().orders_paid?.description).toBeTruthy();
  });
});
