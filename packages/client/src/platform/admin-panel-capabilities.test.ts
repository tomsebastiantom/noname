import { readFileSync } from "node:fs";
import { COMPONENT_PERMISSIONS, PERMISSIONS } from "@noname/auth";
import { platformAdminManagerLabelsSchema } from "@noname/catalog";
import type { AdminManifestPanel } from "@noname/contracts";
import { platformAdminManagerLabels } from "@noname/layout-defaults/platform-admin-manager-labels";
import { describe, expect, it } from "vitest";
import {
  ADMIN_PANEL_CAPABILITIES,
  ADMIN_PANEL_CAPABILITY_COMPONENTS,
  ADMIN_PANEL_CAPABILITY_KEYS,
  type AdminPanelCapabilityAccess,
  adminPanelCapabilityComponent,
  adminPanelCapabilitySpec,
  isAdminPanelCapabilityAllowedOnSurface,
  isRegisteredAdminPanelCapability,
} from "./admin-panel-capabilities";

function panel(overrides: Partial<AdminManifestPanel> = {}): AdminManifestPanel {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    revision: 1,
    title: "Admin panels and routes",
    description: "Manage platform admin configuration.",
    renderMode: "capability",
    panelKey: "platform_admin_routes_manager",
    contentRefs: [],
    ...overrides,
  };
}

function access(overrides: Partial<AdminPanelCapabilityAccess> = {}): AdminPanelCapabilityAccess {
  return {
    route: { surface: "platform" },
    grantedPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    ...overrides,
  };
}

describe("client admin panel capability registry", () => {
  it("uses the shared registered vocabulary and maps every registered key to a real renderer", () => {
    expect(ADMIN_PANEL_CAPABILITY_KEYS).toEqual(Object.keys(ADMIN_PANEL_CAPABILITIES));
    expect(ADMIN_PANEL_CAPABILITY_KEYS).toEqual(["platform_admin_routes_manager"]);
    expect(Object.keys(ADMIN_PANEL_CAPABILITY_COMPONENTS)).toEqual(ADMIN_PANEL_CAPABILITY_KEYS);
    expect(ADMIN_PANEL_CAPABILITIES.platform_admin_routes_manager.requiredPermissions).toEqual(
      COMPONENT_PERMISSIONS.AdminRoutesManager?.all,
    );
    expect(ADMIN_PANEL_CAPABILITIES.platform_admin_routes_manager.surfaces).toEqual(["platform"]);
  });

  it("maps the manager capability to a spec naming the admin component only with surface and permission", () => {
    const spec = adminPanelCapabilitySpec(panel({ title: "Routes registry" }), access());
    expect(spec).not.toBeNull();
    if (!spec) throw new Error("expected a capability spec");
    expect(spec.root).toBe("panel");
    const element = spec.elements[spec.root];
    expect(element?.type).toBe("AdminRoutesManager");
    expect(element?.props).toMatchObject({
      ...platformAdminManagerLabels,
      title: "Routes registry",
      description: "Manage platform admin configuration.",
    });
    expect(ADMIN_PANEL_CAPABILITY_COMPONENTS.platform_admin_routes_manager).toBe(
      "AdminRoutesManager",
    );
    // The registry test would import the whole admin/auth graph (which needs the unbuilt browser-sdk in this
    // worktree). Catalog/renderer parity checks every admin schema has a registration; pin the exact registry
    // entry here without importing that graph.
    const registrySource = readFileSync(new URL("../admin/registry.ts", import.meta.url), "utf8");
    expect(registrySource).toMatch(/^\s{2}AdminRoutesManager,$/m);
  });

  it("refuses tenant/both surfaces, missing caller permissions and unknown capabilities", () => {
    expect(adminPanelCapabilitySpec(panel(), access({ route: { surface: "tenant" } }))).toBeNull();
    expect(adminPanelCapabilitySpec(panel(), access({ route: { surface: "both" } }))).toBeNull();
    expect(adminPanelCapabilitySpec(panel(), access({ grantedPermissions: [] }))).toBeNull();
    expect(
      adminPanelCapabilitySpec(panel(), access({ grantedPermissions: ["page:draft_write"] })),
    ).toBeNull();
    expect(
      adminPanelCapabilitySpec(panel({ panelKey: "missing_capability" }), access()),
    ).toBeNull();
    expect(
      adminPanelCapabilitySpec(panel({ renderMode: "spec", panelKey: undefined }), access()),
    ).toBeNull();
    expect(adminPanelCapabilityComponent("missing_capability")).toBeNull();
    expect(adminPanelCapabilityComponent("platform_admin_routes_manager")).toBe(
      "AdminRoutesManager",
    );
    expect(isRegisteredAdminPanelCapability("platform_admin_routes_manager")).toBe(true);
    expect(isRegisteredAdminPanelCapability("missing_capability")).toBe(false);
    expect(
      isAdminPanelCapabilityAllowedOnSurface("platform_admin_routes_manager", "platform"),
    ).toBe(true);
    expect(isAdminPanelCapabilityAllowedOnSurface("platform_admin_routes_manager", "tenant")).toBe(
      false,
    );
    expect(isAdminPanelCapabilityAllowedOnSurface("platform_admin_routes_manager", "both")).toBe(
      false,
    );
  });

  it("keeps the default flat label object complete against the catalog schema", () => {
    expect(platformAdminManagerLabelsSchema.safeParse(platformAdminManagerLabels).success).toBe(
      true,
    );
    expect(platformAdminManagerLabels.title.length).toBeGreaterThan(0);
    for (const legacy of [
      "sectionLabel",
      "sectionPlaceholder",
      "sectionColumnHeader",
      "sectionOrderTemplate",
      "orderLabel",
      "iconLabel",
      "iconPlaceholder",
    ]) {
      expect(platformAdminManagerLabelsSchema.shape, legacy).not.toHaveProperty(legacy);
      expect(platformAdminManagerLabels, legacy).not.toHaveProperty(legacy);
    }
  });
});
