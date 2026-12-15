import { PERMISSIONS } from "@noname/auth";
import { COMMERCE_PERMISSION_KEYS } from "@noname/verticals/commerce";
import { describe, expect, it, vi } from "vitest";
import type {
  ContentDocumentService,
  LayoutDocumentService,
  PageTreeService,
  TenantSettingsService,
} from "../../kernel/documents/ports";
import type { AnalyticsService } from "../analytics/ports";
import type {
  AudienceExperienceDeliveryService,
  AudienceMembershipService,
} from "../audiences/ports";
import type { FlagService } from "../flags/ports";
import { createEdgeService } from "./service";

/**
 * An extension-owned admin panel exists only where the extension is installed.
 *
 * The layout catalogue now contains the panel (so the client can route to it), so the origin is the place that
 * decides whether this org may see it and whether its nav / overview link is projected.
 */
function serviceWith(enabled: string[]) {
  const resolution = vi.fn(async (_org: string, template: string) => {
    if (template === "admin_orders") {
      return {
        templateName: "admin_orders",
        segment: "default",
        version: 1,
        spec: { root: "panel", elements: { panel: { type: "OrdersAdmin", props: {} } } },
        contentRef: null,
        renderAs: "panel" as const,
        shellRef: "admin_shell",
        conflicts: [],
      };
    }
    if (template === "admin_shell") {
      return {
        templateName: "admin_shell",
        segment: "default",
        version: 1,
        spec: {
          root: "shell",
          elements: {
            shell: {
              type: "AdminShell",
              props: {
                navItems: [
                  { id: "home", href: "/admin" },
                  { id: "orders", href: "/admin/orders" },
                ],
              },
            },
          },
        },
        contentRef: null,
        renderAs: "shell" as const,
        shellRef: null,
        conflicts: [],
      };
    }
    return {
      templateName: template,
      segment: "default",
      version: 1,
      spec: { root: "panel", elements: { panel: { type: "NoAccessPanel", props: {} } } },
      contentRef: null,
      renderAs: "panel" as const,
      shellRef: "admin_shell",
      conflicts: [],
    };
  });

  const layout = { resolve: resolution } as unknown as LayoutDocumentService;
  const content = { resolve: vi.fn() } as unknown as ContentDocumentService;
  const tenantSettings = {
    get: async () => ({ defaultLocale: "en-US" }),
  } as unknown as TenantSettingsService;
  const pages = { resolveByUrl: vi.fn() } as unknown as PageTreeService;
  const audiences = {
    getActiveMemberships: vi.fn(async () => []),
  } as unknown as AudienceMembershipService & AudienceExperienceDeliveryService;
  const flags = { evaluate: vi.fn(async () => []) } as unknown as FlagService;
  const analytics = {
    ingestServerEvent: vi.fn(async () => undefined),
  } as unknown as AnalyticsService;
  const service = createEdgeService(
    layout,
    content,
    tenantSettings,
    audiences,
    flags,
    analytics,
    pages,
    { enabledNames: async () => enabled },
  );
  return { service, resolution };
}

const permissions = new Set<string>([
  PERMISSIONS.AUTH_MANAGE,
  COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
]);

describe("extension admin panel gating", () => {
  it("serves the extension panel and its nav item when the extension is installed", async () => {
    const { service } = serviceWith(["commerce"]);
    const schema = await service.getSchema("org-1", {
      template: "admin_orders",
      permissions,
    });
    expect(
      (schema.layout as { elements: Record<string, { type?: string }> }).elements.panel?.type,
    ).toBe("OrdersAdmin");
    const shell = schema.shell as { elements: Record<string, { props?: Record<string, unknown> }> };
    const nav = shell.elements.shell?.props?.navItems as Array<{ id: string }>;
    expect(nav.map((item) => item.id)).toContain("orders");
  });

  it("answers the no-access panel and hides the nav item when the extension is not installed", async () => {
    const { service, resolution } = serviceWith([]);
    const schema = await service.getSchema("org-1", {
      template: "admin_orders",
      permissions,
    });
    expect(
      (schema.layout as { elements: Record<string, { type?: string }> }).elements.panel?.type,
    ).toBe("NoAccessPanel");
    expect(resolution).toHaveBeenCalledWith("org-1", "no_access", "default", { surface: "tenant" });
    const shell = schema.shell as { elements: Record<string, { props?: Record<string, unknown> }> };
    const nav = shell.elements.shell?.props?.navItems as Array<{ id: string }>;
    expect(nav.map((item) => item.id)).toEqual(["home"]);
  });
});
