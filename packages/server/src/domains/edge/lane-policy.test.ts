import { describe, expect, it, vi } from "vitest";
import type {
  ContentDocumentService,
  LayoutDocumentService,
  RouteService,
  TenantSettingsService,
  TenantSettingsView,
} from "../../kernel/documents/ports";
import { NotFoundError } from "../../kernel/errors/domain-error";
import type { AnalyticsService } from "../analytics/ports";
import type {
  AudienceExperienceDeliveryService,
  AudienceMembershipService,
} from "../audiences/ports";
import type { FlagService } from "../flags/ports";
import { createEdgeService } from "./service";

/**
 * Lane policy: the editor lane and the visitor lane fail differently on purpose, and only the visitor
 * lane carries tenant branding.
 *
 * Pinned here because both are easy to "fix" into the same shape by accident, and both have a cost:
 * a visitor page that throws when a layout row is missing takes the whole storefront down; an editor that
 * renders without its shell shows a canvas with no chrome to work in.
 */

const loginSpec = {
  root: "page",
  elements: {
    page: {
      type: "AuthLayout",
      props: { layout: "centered", brandTitle: "Old", brandSubtitle: "Old" },
      children: ["form"],
    },
    form: {
      type: "LoginForm",
      props: { logoUrl: null, footerText: null, views: { login: { title: "Old" } } },
    },
  },
};

const pageSpec = { root: "main", elements: { main: { type: "Stack", props: {}, children: [] } } };

const editingSettings: Partial<TenantSettingsView> = {
  branding: {
    displayName: "Yoga Store",
    brandSubtitle: "Members",
    logoUrl: "https://cdn/logo.svg",
    footerText: "© Yoga",
  },
};

function createService(opts: {
  page?: Record<string, unknown> | null;
  editorShell?: Record<string, unknown> | null;
  settings?: Partial<TenantSettingsView>;
}) {
  const page = opts.page === undefined ? pageSpec : opts.page;
  const editorShell =
    opts.editorShell === undefined
      ? { root: "shell", elements: { shell: { type: "EditorShell", props: {} } } }
      : opts.editorShell;

  const layout = {
    async resolve(_orgId: string, template: string) {
      const spec = template === "visual_editor" ? editorShell : page;
      if (!spec) return null;
      return {
        templateName: template,
        segment: "default",
        version: 1,
        spec,
        contentRef: null,
        renderAs: "standalone" as const,
        shellRef: null,
        conflicts: [],
      };
    },
  } as unknown as LayoutDocumentService;

  const content = { resolve: vi.fn(async () => null) } as unknown as ContentDocumentService;
  const tenantSettings = {
    async get() {
      return {
        defaultLocale: "en-US",
        branding: {},
        auth: { providers: [], idpIds: {}, allowPassword: true },
        ...opts.settings,
      };
    },
  } as unknown as TenantSettingsService;
  const pages = {} as unknown as RouteService;
  const audiences = {
    getActiveMemberships: vi.fn(async () => []),
    resolveExperience: vi.fn(async () => null),
    resolveAudienceBinding: vi.fn(async () => null),
  } as unknown as AudienceMembershipService & AudienceExperienceDeliveryService;
  const flags = { evaluate: vi.fn(async () => []) } as unknown as FlagService;
  const analytics = {
    ingestServerEvent: vi.fn(async () => undefined),
  } as unknown as AnalyticsService;

  return createEdgeService(layout, content, tenantSettings, audiences, flags, analytics, pages, {
    status: vi.fn(async () => ({ ready: true as const })),
  });
}

describe("branding is a visitor overlay, not authored content", () => {
  it("never overlays tenant branding on the editor lane", async () => {
    const edge = createService({ page: loginSpec, settings: editingSettings });
    const result = await edge.getSchema("org-1", { template: "login", edit: true });
    const elements = result.layout?.elements as Record<string, { props: Record<string, unknown> }>;

    // The editor gets the stored document; saving it back must not persist tenant branding.
    expect(elements.page?.props.brandTitle).toBe("Old");
    expect(elements.form?.props.logoUrl).toBeNull();
  });

  it("overlays branding on the visitor lane", async () => {
    const edge = createService({ page: loginSpec, settings: editingSettings });
    const result = await edge.getSchema("org-1", { template: "login" });
    const elements = result.layout?.elements as Record<string, { props: Record<string, unknown> }>;

    expect(elements.page?.props.brandTitle).toBe("Yoga Store");
  });

  it("logs when a reshaped login spec no longer carries the branding elements", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const edge = createService({ page: pageSpec, settings: editingSettings });
      const result = await edge.getSchema("org-1", { template: "login" });

      // The spec is returned untouched: product defaults, not a crash.
      expect(result.layout).toEqual(pageSpec);
      expect(info).toHaveBeenCalledWith("[edge] login.branding.skipped", {
        orgId: "org-1",
        template: "login",
      });
    } finally {
      info.mockRestore();
    }
  });
});

describe("lane failure policy", () => {
  it("serves an empty page instead of failing when the layout row is missing", async () => {
    const edge = createService({ page: null });
    const result = await edge.getSchema("org-1", { template: "home" });

    expect(result.layout).toBeNull();
    expect(result.shell).toBeNull();
    expect(result.renderAs).toBe("standalone");
  });

  it("fails loudly when the editor shell is missing, because the shell is the editor", async () => {
    const edge = createService({ editorShell: null });

    await expect(edge.getSchema("org-1", { template: "home", edit: true })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(edge.getSchema("org-1", { template: "home", edit: true })).rejects.toMatchObject({
      code: "NOT_FOUND",
      httpStatus: 404,
    });
    await expect(edge.getSchema("org-1", { template: "home", edit: true })).rejects.toThrow(
      "Editor shell layout not found: visual_editor",
    );
  });
});
