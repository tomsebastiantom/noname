import { COMMERCE_PERMISSION_KEYS } from "@noname/verticals/commerce/manifest";
import { describe, expect, it } from "vitest";
import {
  extensionAdminMenuContributions,
  extensionAdminPanelEntries,
  extensionAdminPermissionReferences,
  extensionAdminPermissionRules,
  extensionOverviewProbeLabels,
  extensionOverviewProbes,
} from "./admin-panels";
import { commerceComponentSchemas } from "./commerce/catalog-schemas";

describe("extension admin panel contributions", () => {
  it("declares the commerce orders panel with its own route, menu contribution, spec and permission", () => {
    const entry = extensionAdminPanelEntries().find(({ panel }) => panel.key === "admin_orders");
    expect(entry?.extension).toBe("commerce");
    expect(entry?.panel.component).toBe("OrdersAdmin");
    expect(entry?.panel.path).toBe("/admin/orders");
    expect(entry?.panel.permission).toEqual({
      all: [COMMERCE_PERMISSION_KEYS.ORDERS_VIEW],
    });
    expect(entry?.panel.spec.elements).toHaveProperty("ordersAdmin");
    expect(entry?.panel.menu).toEqual({
      menuId: "admin.sidebar",
      groupId: "primary",
      nodeId: "orders",
      label: "Orders",
      icon: "order",
      order: 70,
    });
    // The spec names a component the extension's own catalog schema declares.
    expect(commerceComponentSchemas).toHaveProperty("OrdersAdmin");
  });

  it("declares only an explicit menu contribution and no route-derived nav block", () => {
    const contributions = extensionAdminMenuContributions();
    expect(contributions).toHaveLength(1);
    expect(contributions[0]).toMatchObject({
      extension: "commerce",
      panel: { key: "admin_orders", adminRouteId: "orders" },
      menu: {
        menuId: "admin.sidebar",
        groupId: "primary",
        nodeId: "orders",
        label: "Orders",
        icon: "order",
        order: 70,
      },
    });
    const entry = extensionAdminPanelEntries().find(({ panel }) => panel.key === "admin_orders");
    expect(entry?.panel).not.toHaveProperty("nav");
  });

  it("derives component and route permission tables from the panel declaration", () => {
    const rules = extensionAdminPermissionRules();
    expect(rules.components.OrdersAdmin).toEqual({
      all: [COMMERCE_PERMISSION_KEYS.ORDERS_VIEW],
    });
    expect(rules.routes.orders).toEqual({ all: [COMMERCE_PERMISSION_KEYS.ORDERS_VIEW] });
    expect(extensionAdminPermissionReferences()).toContain(COMMERCE_PERMISSION_KEYS.ORDERS_VIEW);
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
