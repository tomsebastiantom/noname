import { COMMERCE_PERMISSION_KEYS } from "@noname/verticals/commerce/manifest";
import { describe, expect, it } from "vitest";
import {
  extensionAdminContributions,
  extensionAdminMenuContributions,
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

  it("exposes the explicit menu contribution alongside the legacy nav declaration", () => {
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
    // The legacy declaration stays for the old client/edge helpers until L142 removes it.
    expect(contributions[0]?.panel.nav?.id).toBe("orders");
  });

  it("derives nav items, labels and permission tables from the declaration", () => {
    expect(extensionAdminNavItems("nav")).toContainEqual({
      id: "orders",
      href: "/admin/orders",
    });
    expect(extensionAdminNavLabels("nav")).toMatchObject({
      orders: "Orders",
    });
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

  it("orders extension groups and panels and prunes empty groups", () => {
    extensionAdminContributions["test-ordering"] = {
      groups: [
        { section: "settings", id: "late_group", label: "Late", order: 20 },
        { section: "settings", id: "early_group", label: "Early", order: 10 },
      ],
      panels: [
        {
          key: "test_late",
          path: "/admin/test-late",
          adminRouteId: "test_late",
          component: "TestLate",
          permission: {},
          spec: {},
          nav: {
            section: "settings",
            id: "test_late",
            label: "Late panel",
            description: "Late panel",
            group: "late_group",
            order: 2,
          },
        },
        {
          key: "test_early",
          path: "/admin/test-early",
          adminRouteId: "test_early",
          component: "TestEarly",
          permission: {},
          spec: {},
          nav: {
            section: "settings",
            id: "test_early",
            label: "Early panel",
            description: "Early panel",
            group: "early_group",
            order: 1,
          },
        },
        {
          key: "test_flat",
          path: "/admin/test-flat",
          adminRouteId: "test_flat",
          component: "TestFlat",
          permission: {},
          spec: {},
          nav: {
            section: "settings",
            id: "test_flat",
            label: "Flat panel",
            description: "Flat panel",
            order: 5,
          },
        },
      ],
    };
    try {
      expect(extensionAdminNavItems("settings")).toEqual([
        { id: "test_flat", href: "/admin/test-flat" },
        {
          id: "early_group",
          children: [{ id: "test_early", href: "/admin/test-early" }],
        },
        {
          id: "late_group",
          children: [{ id: "test_late", href: "/admin/test-late" }],
        },
      ]);
      expect(extensionAdminNavLabels("settings")).toMatchObject({
        early_group: "Early",
        test_early: "Early panel",
      });
    } finally {
      delete extensionAdminContributions["test-ordering"];
    }
  });

  it("rejects a panel that names an undeclared nav group", () => {
    extensionAdminContributions["test-bad-group"] = {
      panels: [
        {
          key: "test_bad",
          path: "/admin/test-bad",
          adminRouteId: "test_bad",
          component: "TestBad",
          permission: {},
          spec: {},
          nav: {
            section: "settings",
            id: "test_bad",
            label: "Bad panel",
            description: "Bad panel",
            group: "missing_group",
          },
        },
      ],
    };
    try {
      expect(() => extensionAdminNavItems("settings")).toThrow(/unknown nav group/);
    } finally {
      delete extensionAdminContributions["test-bad-group"];
    }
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
