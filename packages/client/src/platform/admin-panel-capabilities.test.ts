import { readFileSync } from "node:fs";
import { platformAdminManagerLabelsSchema } from "@noname/catalog";
import type { AdminManifestPanel } from "@noname/contracts";
import { platformAdminManagerLabels } from "@noname/layout-defaults/platform-admin-manager-labels";
import { describe, expect, it } from "vitest";
import {
  ADMIN_PANEL_CAPABILITY_COMPONENTS,
  ADMIN_PANEL_CAPABILITY_KEYS,
  adminPanelCapabilityComponent,
  adminPanelCapabilitySpec,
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

describe("client admin panel capability registry", () => {
  it("mirrors the server's registered capability keys and adds the manager key", () => {
    const source = readFileSync(
      new URL(
        "../../../server/src/domains/platform-admin/panel-capabilities.ts",
        import.meta.url,
      ),
      "utf8",
    );
    const serverKeys = [...source.matchAll(/^\s{2}([a-z][a-z0-9_]*):\s*"/gm)].map(
      (match) => match[1],
    );
    expect(serverKeys).toContain("platform_admin_routes_manager");
    expect([...ADMIN_PANEL_CAPABILITY_KEYS]).toEqual(serverKeys);
  });

  it("maps the manager capability to a spec naming the admin component", () => {
    const spec = adminPanelCapabilitySpec(panel({ title: "Routes registry" }));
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
    // worktree). The catalog/renderer parity guard checks every admin schema has a registration; pin the exact
    // registry entry here without importing that graph.
    const registrySource = readFileSync(
      new URL("../admin/registry.ts", import.meta.url),
      "utf8",
    );
    expect(registrySource).toMatch(/^\s{2}AdminRoutesManager,$/m);
  });

  it("returns null for unknown capabilities instead of falling back to a static component", () => {
    expect(adminPanelCapabilityComponent("missing_capability")).toBeNull();
    expect(adminPanelCapabilitySpec(panel({ panelKey: "missing_capability" }))).toBeNull();
    expect(
      adminPanelCapabilitySpec(panel({ renderMode: "spec", panelKey: undefined })),
    ).toBeNull();
    expect(adminPanelCapabilityComponent("platform_admin_routes_manager")).toBe(
      "AdminRoutesManager",
    );
    expect(isRegisteredAdminPanelCapability("platform_admin_routes_manager")).toBe(true);
    expect(isRegisteredAdminPanelCapability("missing_capability")).toBe(false);
  });

  it("keeps the default flat label object complete against the catalog schema", () => {
    expect(platformAdminManagerLabelsSchema.safeParse(platformAdminManagerLabels).success).toBe(
      true,
    );
    expect(platformAdminManagerLabels.title.length).toBeGreaterThan(0);
  });
});
