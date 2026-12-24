import { describe, expect, it, vi } from "vitest";
import type {
  ContentDocumentService,
  LayoutDocumentService,
  RouteService,
  TenantSettingsService,
  TenantSettingsView,
} from "../../kernel/documents/ports";
import type { AnalyticsService } from "../analytics/ports";
import type {
  AudienceExperienceDeliveryService,
  AudienceMembershipService,
} from "../audiences/ports";
import type { FlagService } from "../flags/ports";
import { createEdgeService } from "./service";

const loginSpec = {
  root: "page",
  elements: {
    page: {
      type: "AuthLayout",
      props: { layout: "centered", brandTitle: "Old", brandSubtitle: "Old" },
    },
    form: {
      type: "LoginForm",
      props: { logoUrl: null, footerText: null, views: { login: { title: "Old" } } },
    },
  },
};

function service(settings: Partial<TenantSettingsView>) {
  const layout = {
    async resolve(_orgId: string, template: string, segment: string) {
      return {
        templateName: template,
        segment,
        version: 1,
        spec: loginSpec,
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
        ...settings,
      };
    },
  } as unknown as TenantSettingsService;
  const pages = {} as unknown as RouteService;
  const audiences = {
    getActiveMemberships: vi.fn(async () => []),
    resolveExperience: vi.fn(async () => null),
  } as unknown as AudienceMembershipService & AudienceExperienceDeliveryService;
  const flags = { evaluate: vi.fn(async () => []) } as unknown as FlagService;
  const analytics = {
    ingestServerEvent: vi.fn(async () => undefined),
  } as unknown as AnalyticsService;

  return createEdgeService(layout, content, tenantSettings, audiences, flags, analytics, pages, {
    status: vi.fn(async () => ({ ready: true as const })),
  });
}

describe("login branding injection", () => {
  it("overlays tenant settings onto the shared login spec", async () => {
    const edge = service({
      branding: {
        displayName: "Yoga Store",
        brandSubtitle: "Members",
        logoUrl: "https://cdn/logo.svg",
        footerText: "© Yoga",
      },
      auth: {
        providers: [],
        idpIds: {},
        allowPassword: true,
        login: { layout: "split", title: "Welcome", subtitle: "Sign in" },
      },
    } as Partial<TenantSettingsView>);

    const schema = await edge.getSchema("org-1", { template: "login" });
    const elements = schema.layout?.elements as Record<string, { props: Record<string, unknown> }>;

    expect(elements.page?.props).toMatchObject({
      layout: "split",
      brandTitle: "Yoga Store",
      brandSubtitle: "Members",
    });
    expect(elements.form?.props).toMatchObject({
      logoUrl: "https://cdn/logo.svg",
      footerText: "© Yoga",
      views: { login: { title: "Welcome", description: "Sign in" } },
    });
  });

  it("keeps product defaults when no branding is set", async () => {
    const edge = service({});
    const schema = await edge.getSchema("org-1", { template: "login" });
    const elements = schema.layout?.elements as Record<string, { props: Record<string, unknown> }>;

    expect(elements.page?.props.brandTitle).toBe("Old");
    expect(elements.page?.props.layout).toBe("centered");
    const form = elements.form;
    if (!form) throw new Error("expected login form element");
    const views = form.props.views as { login?: { title?: string } };
    expect(views.login?.title).toBe("Old");
  });
});
