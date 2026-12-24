import { ADMIN_ROUTE_PERMISSIONS, PERMISSIONS } from "@noname/auth";
import { strictEdgeSchemaResponseSchema } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";
import type {
  ContentDocumentService,
  LayoutDocumentService,
  RouteResolution,
  RouteService,
  TenantSettingsService,
} from "../../kernel/documents/ports";
import type { AnalyticsService } from "../analytics/ports";
import type {
  AudienceExperienceDeliveryService,
  AudienceMembershipService,
} from "../audiences/ports";
import type { FlagService } from "../flags/ports";
import type { PublicSiteReadiness } from "../tenant-registry/ports";
import { createEdgeService } from "./service";

const sessionId = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";
const decisionId = "0ac94ef7-22b0-4a0d-8e5b-56c0d8a58f5c";
const membership = {
  orgId: "org-1",
  userId: "user-1",
  audienceKey: "recent_buyer",
  sourceActivityId: "commerce.order.paid:cart-1",
  typeVersion: 3,
  assignedAt: new Date("2026-09-01T00:00:00Z"),
  expiresAt: null,
  revokedAt: null,
};
const match = {
  membership,
  binding: {
    id: "9e348887-3b25-4da0-b811-3ee79c10ccf9",
    orgId: "org-1",
    audienceKey: "recent_buyer",
    version: 2,
    pageKey: "/products/sku-1",
    locale: "en-US",
    schemaId: "product-layout",
    variantId: "summer-sale",
    goalEvent: "commerce.order.paid",
    attributionWindowDays: 30,
    status: "active",
    createdBy: "admin-1",
    createdAt: new Date("2026-09-01T00:00:00Z"),
    activatedAt: new Date("2026-09-01T00:00:00Z"),
  },
};
const dimensions = {
  decisionId,
  sessionId,
  audienceKey: "recent_buyer",
  audienceDefinitionVersion: 3,
  bindingId: match.binding.id,
  bindingVersion: 2,
  pageKey: "/products/sku-1",
  locale: "en-US",
  schemaId: "product-layout",
  variantId: "summer-sale",
};

const readyReadiness: PublicSiteReadiness = {
  status: vi.fn(async () => ({ ready: true as const })),
};

function createService(
  analyticsOverride?: Partial<AnalyticsService>,
  layoutContentRef: string | null = null,
  resolution?: RouteResolution,
  readiness: PublicSiteReadiness = readyReadiness,
) {
  const resolvedVariants: string[] = [];
  const resolvedOptions: Array<{ environment?: string } | undefined> = [];
  const layout = {
    async resolve(
      _orgId: string,
      template: string,
      variant: string,
      options?: { environment?: string },
    ) {
      resolvedVariants.push(variant);
      resolvedOptions.push(options);
      return {
        templateName: template,
        segment: variant,
        version: 1,
        spec: { type: "Page", props: { variant } },
        contentRef: layoutContentRef,
        renderAs: "standalone" as const,
        shellRef: null,
        conflicts: [],
      };
    },
  } as unknown as LayoutDocumentService;
  const content = { resolve: vi.fn() } as unknown as ContentDocumentService;
  const tenantSettings = {
    async get() {
      return { defaultLocale: "en-US" };
    },
  } as unknown as TenantSettingsService;
  const pages = {
    async resolveUrl() {
      return (
        resolution ?? {
          kind: "route" as const,
          route: {
            routeId: "route-id-not-the-path",
            path: "/products/sku-1",
            layoutRef: "product",
            contentRef: "",
            locale: "en-US",
          },
          locale: "en-US",
          path: "/products/sku-1",
          canonicalUrl: "/products/sku-1",
        }
      );
    },
  } as unknown as RouteService;
  const audiences = {
    getActiveMemberships: vi.fn(async () => [membership]),
    resolveExperience: vi.fn(async () => match),
    resolveAudienceBinding: vi.fn(async (_orgId: string, audienceKey: string) =>
      audienceKey === "recent_buyer" ? match.binding : null,
    ),
    createExperienceDecision: vi.fn(async () => dimensions),
    markExperienceDecisionRendered: vi.fn(async () => ({ dimensions, newlyRendered: true })),
  } as unknown as AudienceMembershipService & AudienceExperienceDeliveryService;
  const flags = {
    evaluate: vi.fn(async () => [{ flagKey: "sale", value: true }]),
  } as unknown as FlagService;
  const analytics = {
    ingestServerEvent: vi.fn(async () => undefined),
    ...analyticsOverride,
  } as unknown as AnalyticsService;

  return {
    service: createEdgeService(
      layout,
      content,
      tenantSettings,
      audiences,
      flags,
      analytics,
      pages,
      readiness,
    ),
    audiences,
    flags,
    analytics,
    resolvedVariants,
    resolvedOptions,
    content,
  };
}

describe("Edge verified experience resolution", () => {
  it("uses a normalized route page key, records a decision, and emits trusted served attribution", async () => {
    const { service, audiences, flags, analytics } = createService();
    const result = await service.getSchema("org-1", {
      url: "https://shop.example/products/sku-1?ref=email",
      verifiedUserId: "user-1",
      sessionId,
    });

    expect(audiences.resolveExperience).toHaveBeenCalledWith("org-1", "user-1", {
      pageKey: "/products/sku-1",
      locale: "en-US",
    });
    expect(audiences.createExperienceDecision).toHaveBeenCalledWith(
      "org-1",
      "user-1",
      sessionId,
      match,
    );
    expect(result.experience).toEqual({
      audienceKey: "recent_buyer",
      audienceDefinitionVersion: 3,
      bindingId: match.binding.id,
      bindingVersion: 2,
      decisionId,
      pageKey: "/products/sku-1",
      locale: "en-US",
      schemaId: "product-layout",
      variantId: "summer-sale",
    });
    expect(flags.evaluate).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({
        subject: { kind: "account", key: "user-1" },
        audienceKeys: ["recent_buyer"],
        contextProperties: {
          pageKey: "/products/sku-1",
          locale: "en-US",
          layoutVariant: "summer-sale",
        },
        schemaId: "product-layout",
        variantId: null,
      }),
    );
    expect(analytics.ingestServerEvent).toHaveBeenCalledWith(
      "experience.served",
      expect.objectContaining({ orgId: "org-1", decisionId, bindingId: match.binding.id }),
    );
  });

  it("does not serve a personalized variant without a valid session decision context", async () => {
    const { service, audiences, resolvedVariants } = createService();
    const result = await service.getSchema("org-1", {
      url: "https://shop.example/products/sku-1",
      verifiedUserId: "user-1",
      sessionId: "not-a-uuid",
    });

    expect(result.experience).toBeNull();
    expect(resolvedVariants).toContain("default");
    expect(audiences.createExperienceDecision).not.toHaveBeenCalled();
  });

  it("accepts a rendered decision only through server-stored dimensions", async () => {
    const { service, audiences, analytics } = createService();

    await expect(
      service.recordExperienceRendered("org-1", "user-1", sessionId, decisionId),
    ).resolves.toBe(true);
    expect(audiences.markExperienceDecisionRendered).toHaveBeenCalledWith(
      "org-1",
      "user-1",
      sessionId,
      decisionId,
    );
    expect(analytics.ingestServerEvent).toHaveBeenCalledWith(
      "experience.rendered",
      expect.objectContaining({ orgId: "org-1", decisionId, audienceKey: "recent_buyer" }),
    );
  });
});

describe("Edge locale redirects and missing pages", () => {
  it("returns the canonical/navigation redirect without resolving a layout", async () => {
    const { service, resolvedVariants } = createService(undefined, null, {
      kind: "redirect",
      to: "/fr-ca/about",
      status: 301,
      reason: "canonical",
      locale: "fr-CA",
      path: "/about",
    });

    const result = await service.getSchema("org-1", { url: "/FR-ca/about" });

    expect(result.redirect).toEqual({ to: "/fr-ca/about", status: 301 });
    expect(result.layout).toBeNull();
    expect(resolvedVariants).toHaveLength(0);
    expect(strictEdgeSchemaResponseSchema.safeParse(result).success).toBe(true);
  });

  it("answers a missing default-locale page as not found", async () => {
    const { service } = createService(undefined, null, {
      kind: "not_found",
      locale: "en-US",
      path: "/missing",
      reason: "missing_route",
    });

    await expect(service.getSchema("org-1", { url: "/missing" })).rejects.toMatchObject({
      code: "NOT_FOUND",
      httpStatus: 404,
    });
  });
});

describe("Edge admin audience preview (RFC-PREVIEW-001)", () => {
  it("renders the named audience's variant without a membership and without attribution", async () => {
    const { service, audiences, analytics, resolvedVariants } = createService();
    const result = await service.getSchema("org-1", {
      url: "https://shop.example/products/sku-1",
      verifiedUserId: "admin-1",
      sessionId,
      preview: { audienceKey: "recent_buyer" },
    });

    expect(audiences.resolveAudienceBinding).toHaveBeenCalledWith("org-1", "recent_buyer", {
      pageKey: "/products/sku-1",
      locale: "en-US",
    });
    expect(resolvedVariants).toContain("summer-sale");
    expect(result.preview).toEqual({
      audienceKey: "recent_buyer",
      variantId: "summer-sale",
      pageKey: "/products/sku-1",
    });
    // A preview is a read: no decision, no served event, and the visitor resolver is not consulted.
    expect(audiences.createExperienceDecision).not.toHaveBeenCalled();
    expect(audiences.resolveExperience).not.toHaveBeenCalled();
    expect(analytics.ingestServerEvent).not.toHaveBeenCalledWith(
      "experience.served",
      expect.anything(),
    );
    expect(result.experience).toBeNull();
  });

  it("renders the default and reports no binding when the audience has none for the page", async () => {
    const { service, resolvedVariants } = createService();
    const result = await service.getSchema("org-1", {
      url: "https://shop.example/products/sku-1",
      verifiedUserId: "admin-1",
      preview: { audienceKey: "no_binding_here" },
    });

    expect(resolvedVariants).toContain("default");
    expect(result.preview).toEqual({
      audienceKey: "no_binding_here",
      variantId: null,
      pageKey: "/products/sku-1",
    });
  });

  it("ignores a preview on the editor lane", async () => {
    const { service, audiences } = createService();
    const result = await service.getSchema("org-1", {
      url: "https://shop.example/products/sku-1",
      verifiedUserId: "admin-1",
      edit: true,
      preview: { audienceKey: "recent_buyer" },
    });

    expect(audiences.resolveAudienceBinding).not.toHaveBeenCalled();
    expect(result.preview).toBeNull();
  });

  it("resolves the preview environment when a preview session asks for it", async () => {
    const { service, resolvedOptions, content } = createService();

    const result = await service.getSchema("org-1", {
      template: "home",
      url: "https://shop.example/",
      contentRef: "product:product-1",
      previewEnvironment: "preview",
      previewSnapshotId: "snap-1",
    });

    expect(result.previewMode).toBe("preview");
    // Every layout read in the request resolves preview rows, not live ones.
    expect(resolvedOptions.length).toBeGreaterThan(0);
    for (const options of resolvedOptions) {
      expect(options?.environment).toBe("preview");
    }
    // And the merged content entry is resolved from the snapshot.
    expect(content.resolve).toHaveBeenCalledWith("org-1", "product", "product-1", "en-US", {
      environment: "preview",
      snapshotId: "snap-1",
    });
  });

  it("stays on the live environment without a preview session", async () => {
    const { service, resolvedOptions } = createService();
    const result = await service.getSchema("org-1", { template: "home" });

    expect(result.previewMode).toBeNull();
    for (const options of resolvedOptions) {
      expect(options?.environment).toBeUndefined();
    }
  });

  it("previews the creator's unpublished page draft only for the signed editor request at its path", async () => {
    const pageDraft = {
      runId: "run-1",
      path: "/community-pottery-studio",
      locale: "en-US",
      layoutRef: "pottery-draft",
      contentRef: "product:content-1",
    };
    const { service, resolvedOptions, content } = createService();
    content.resolve = vi.fn(async () => ({ data: { title: "Community Pottery" } })) as never;

    const result = await service.getSchema("org-1", {
      edit: true,
      url: "https://shop.example/community-pottery-studio",
      locale: "en-US",
      previewPageDraft: pageDraft,
    });

    expect(result.contentRef).toBe("product:content-1");
    expect(result.templateName).toBe("pottery-draft");
    // The applied draft layout row is a live row (status draft), not a preview-environment copy.
    for (const options of resolvedOptions) {
      expect(options?.environment).toBeUndefined();
    }
    expect(content.resolve).toHaveBeenCalledWith("org-1", "product", "content-1", "en-US", {
      source: "draft",
    });

    // The signed draft context also renders read-only at the planned path (the editor preview can drop edit),
    // but never at another path.
    const nonEditor = createService();
    const nonEditorResult = await nonEditor.service.getSchema("org-1", {
      url: "https://shop.example/community-pottery-studio",
      previewPageDraft: pageDraft,
    });
    expect(nonEditorResult.templateName).toBe("pottery-draft");

    const otherPath = createService();
    const otherPathResult = await otherPath.service.getSchema("org-1", {
      edit: true,
      url: "https://shop.example/somewhere-else",
      previewPageDraft: pageDraft,
    });
    expect(otherPathResult.templateName).not.toBe("pottery-draft");
  });

  it("scopes the signed page draft to its locale", async () => {
    const pageDraft = {
      runId: "run-1",
      path: "/community-pottery-studio",
      locale: "en-US",
      layoutRef: "pottery-draft",
      contentRef: null,
    };
    const { service } = createService();
    const otherLocale = await service.getSchema("org-1", {
      url: "https://shop.example/community-pottery-studio",
      locale: "fr-FR",
      previewPageDraft: pageDraft,
    });
    expect(otherLocale.templateName).not.toBe("pottery-draft");
  });

  it("keeps page-draft content on its draft source when a snapshot preview axis is also set", async () => {
    const pageDraft = {
      runId: "run-1",
      path: "/community-pottery-studio",
      locale: "en-US",
      layoutRef: "pottery-draft",
      contentRef: "product:content-1",
    };
    const { service, content, resolvedOptions } = createService();
    content.resolve = vi.fn(async () => ({ data: { title: "Draft content" } })) as never;
    await service.getSchema("org-1", {
      edit: true,
      url: "https://shop.example/community-pottery-studio",
      locale: "en-US",
      previewPageDraft: pageDraft,
      previewEnvironment: "preview",
      previewSnapshotId: "snap-1",
    });
    expect(content.resolve).toHaveBeenCalledWith("org-1", "product", "content-1", "en-US", {
      source: "draft",
    });
    for (const options of resolvedOptions) {
      expect(options?.environment).toBeUndefined();
    }
  });

  it("keeps the layout's own content live when the page draft has no content draft", async () => {
    const pageDraft = {
      runId: "run-1",
      path: "/community-pottery-studio",
      locale: "en-US",
      layoutRef: "pottery-draft",
      contentRef: null,
    };
    const { service, content } = createService(undefined, "product:content-1");
    content.resolve = vi.fn(async () => ({ data: { title: "Live content" } })) as never;
    await service.getSchema("org-1", {
      edit: true,
      url: "https://shop.example/community-pottery-studio",
      locale: "en-US",
      previewPageDraft: pageDraft,
    });
    expect(content.resolve).toHaveBeenCalledWith("org-1", "product", "content-1", "en-US", {});
  });

  it("returns a response that satisfies the shared wire contract", async () => {
    const { service } = createService();
    const result = await service.getSchema("org-1", {
      url: "https://shop.example/",
      verifiedUserId: "user-1",
      sessionId,
    });

    // Two things the old assertion missed (CON-06):
    // 1. the service's in-memory value is not what the client receives — dates and undefineds serialize away;
    // 2. the contract is strict, so a field the server *adds* fails here instead of being stripped silently.
    const wire = JSON.parse(JSON.stringify(result)) as unknown;
    // Producer → contract, with strictness: the serialized service output must carry no field the contract does not declare (CON-06).
    const parsed = strictEdgeSchemaResponseSchema.safeParse(wire);
    if (!parsed.success) {
      throw new Error(
        `edge response drifted from the contract: ${parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
          .join("; ")}`,
      );
    }
  });
});

describe("Edge serving never depends on analytics (SRV-DO-02)", () => {
  const request = {
    url: "https://shop.example/products/sku-1?ref=email",
    verifiedUserId: "user-1",
    sessionId,
  };

  it("serves the page when the analytics sink rejects", async () => {
    const { service } = createService({
      ingestServerEvent: vi.fn(async () => {
        throw new Error("clickhouse down");
      }),
    });

    const result = await service.getSchema("org-1", request);

    // Losing an analytics row is cheaper than losing a page.
    expect(result.siteId).toBe("org-1");
    expect(result.renderAs).toBeTruthy();
  });

  it("does not wait for an ingest that never settles", async () => {
    const { service } = createService({
      ingestServerEvent: vi.fn(() => new Promise<never>(() => undefined)),
    });

    // Awaited inline, this test would hang until the suite timeout.
    const result = await service.getSchema("org-1", request);

    expect(result.siteId).toBe("org-1");
  });

  it("marks a decision rendered even when analytics fails", async () => {
    const { service } = createService({
      ingestServerEvent: vi.fn(async () => {
        throw new Error("sink down");
      }),
    });

    await expect(
      service.recordExperienceRendered("org-1", "user-1", sessionId, decisionId),
    ).resolves.toBe(true);
  });
});

/**
 * ADMIN-ACCESS §2.4 / decision 19. A panel deep link whose **public wrapper root survives** a dropped content component
 * used to render a blank page inside the shell: `StackBase` is transparent and `MountAction` carries no permission, so
 * `[MountAction, Panel]` still had one child and the "nothing visible" test never fired. The fallback must be decided by
 * the catalogue's transparent/structural capability, not by a child count or a hardcoded component name.
 */
function createProjectionService(input: {
  pageSpec: Record<string, unknown>;
  shellSpec: Record<string, unknown>;
  noAccessSpec?: Record<string, unknown>;
}) {
  const noAccessSpec = input.noAccessSpec ?? {
    root: "panel",
    elements: {
      panel: { type: "NoAccessPanel", props: { title: "No access", description: "Ask an admin." } },
    },
  };
  const layout = {
    async resolve(_orgId: string, template: string) {
      if (template === "admin_shell") {
        return {
          templateName: template,
          segment: "default",
          version: 1,
          spec: input.shellSpec,
          contentRef: null,
          renderAs: "panel" as const,
          shellRef: null,
          conflicts: [],
        };
      }
      if (template === "no_access") {
        return {
          templateName: template,
          segment: "default",
          version: 1,
          spec: noAccessSpec,
          contentRef: null,
          renderAs: "panel" as const,
          shellRef: "admin_shell",
          conflicts: [],
        };
      }
      return {
        templateName: template,
        segment: "default",
        version: 1,
        spec: input.pageSpec,
        contentRef: null,
        renderAs: "panel" as const,
        shellRef: "admin_shell",
        conflicts: [],
      };
    },
  } as unknown as LayoutDocumentService;
  const content = { resolve: vi.fn(), findByType: vi.fn() } as unknown as ContentDocumentService;
  const tenantSettings = {
    async get() {
      return { defaultLocale: "en-US" };
    },
  } as unknown as TenantSettingsService;
  const pages = { resolveUrl: vi.fn() } as unknown as RouteService;
  const audiences = {
    getActiveMemberships: vi.fn(async () => []),
    resolveExperience: vi.fn(async () => null),
    resolveAudienceBinding: vi.fn(async () => null),
    createExperienceDecision: vi.fn(),
    markExperienceDecisionRendered: vi.fn(),
  } as unknown as AudienceMembershipService & AudienceExperienceDeliveryService;
  const flags = { evaluate: vi.fn(async () => []) } as unknown as FlagService;
  const analytics = {
    ingestServerEvent: vi.fn(async () => undefined),
  } as unknown as AnalyticsService;

  return createEdgeService(
    layout,
    content,
    tenantSettings,
    audiences,
    flags,
    analytics,
    pages,
    readyReadiness,
    {
      enabledNames: async () => ["commerce"],
    },
  );
}

const ADMIN_SHELL = {
  root: "shell",
  elements: {
    shell: {
      type: "AdminShell",
      props: {
        title: "Admin",
        navItems: [
          { id: "home", href: "/admin" },
          { id: "orders", href: "/admin/orders" },
        ],
        // The seed's account nav (L59/H2): a real list the route table can filter. There is no raw href prop any more.
        accountItems: [{ id: "account_security", href: "/admin/settings/security" }],
      },
    },
  },
};

function componentTypes(spec: Record<string, unknown> | null): string[] {
  const elements = (spec?.elements ?? {}) as Record<string, { type?: unknown }>;
  return Object.values(elements).flatMap((element) =>
    typeof element?.type === "string" ? [element.type] : [],
  );
}

describe("edge no-access fallback when a wrapped panel is dropped", () => {
  const wrappedPanel = {
    root: "panel",
    elements: {
      panel: { type: "StackBase", props: {}, children: ["mount", "orders"] },
      mount: { type: "MountAction", props: { action: "loadOrdersAdmin" } },
      orders: { type: "OrdersAdmin", props: {} },
    },
  };

  it("serves the no-access panel when only the transparent wrapper and a read action survive", async () => {
    const service = createProjectionService({ pageSpec: wrappedPanel, shellSpec: ADMIN_SHELL });

    const result = await service.getSchema("org-1", {
      template: "admin_orders",
      permissions: new Set([PERMISSIONS.STOREFRONT_VIEW]),
    });

    expect(componentTypes(result.layout)).toContain("NoAccessPanel");
    expect(componentTypes(result.layout)).not.toContain("OrdersAdmin");
    expect(result.dropped.map((entry) => entry.component)).toContain("OrdersAdmin");

    // The fallback is still served INSIDE the projected shell: a no-access page whose nav leaked every admin item would
    // be the same bug one level up. The nav must be filtered for this session, and the self-service account link is the
    // one entry that survives it.
    const shell = result.shell as {
      root?: string;
      elements?: Record<string, { type?: string; props?: Record<string, unknown> }>;
    } | null;
    expect(shell).not.toBeNull();
    const shellRoot = shell?.root ? shell.elements?.[shell.root] : undefined;
    expect(shellRoot?.type).toBe("AdminShell");
    expect(shellRoot?.props?.navItems).toEqual([]);
    expect(shellRoot?.props?.accountItems).toEqual([
      { id: "account_security", href: "/admin/settings/security" },
    ]);
  });

  it("still serves the no-access panel when the root itself is withheld", async () => {
    const rootDropped = {
      root: "orders",
      elements: { orders: { type: "OrdersAdmin", props: {} } },
    };
    const service = createProjectionService({ pageSpec: rootDropped, shellSpec: ADMIN_SHELL });

    const result = await service.getSchema("org-1", {
      template: "admin_orders",
      permissions: new Set([PERMISSIONS.STOREFRONT_VIEW]),
    });

    expect(componentTypes(result.layout)).toContain("NoAccessPanel");
  });

  it("keeps a page that still has real content after a sibling is dropped", async () => {
    const partly = {
      root: "panel",
      elements: {
        panel: { type: "StackBase", props: {}, children: ["mount", "orders", "notice"] },
        mount: { type: "MountAction", props: { action: "loadOrdersAdmin" } },
        orders: { type: "OrdersAdmin", props: {} },
        notice: { type: "TextBase", props: { content: "This page is being set up." } },
      },
    };
    const service = createProjectionService({ pageSpec: partly, shellSpec: ADMIN_SHELL });

    const result = await service.getSchema("org-1", {
      template: "admin_orders",
      permissions: new Set([PERMISSIONS.STOREFRONT_VIEW]),
    });

    expect(componentTypes(result.layout)).not.toContain("NoAccessPanel");
    expect(componentTypes(result.layout)).toContain("TextBase");
  });
});

/**
 * ADMIN-ACCESS §2.5 / §5.2: the Account section is a list of nav items (`accountItems`), so the shared route table
 * decides it like every other entry. The pre-L59 single raw `accountSecurityHref` prop — which no rule ever saw — is
 * gone from the catalogue schema, the seed and the edge: there is no compatibility normaliser left to resurrect it.
 */
describe("edge projects the shell account nav through the route table", () => {
  const pageSpec = {
    root: "panel",
    elements: { panel: { type: "TextBase", props: { content: "Home" } } },
  };

  it("keeps the filtered account items the seed declares", async () => {
    const service = createProjectionService({ pageSpec, shellSpec: ADMIN_SHELL });

    const result = await service.getSchema("org-1", {
      template: "admin_home",
      permissions: new Set([PERMISSIONS.STOREFRONT_VIEW]),
    });

    const shellProps = (
      result.shell as { elements: Record<string, { props: Record<string, unknown> }> }
    ).elements.shell.props;
    expect(shellProps.accountItems).toEqual([
      { id: "account_security", href: "/admin/settings/security" },
    ]);
  });

  it("removes the account item when its route rule is not satisfied", async () => {
    const original = ADMIN_ROUTE_PERMISSIONS.account_security;
    ADMIN_ROUTE_PERMISSIONS.account_security = { all: [PERMISSIONS.AUTH_MANAGE] };
    try {
      const service = createProjectionService({ pageSpec, shellSpec: ADMIN_SHELL });

      const result = await service.getSchema("org-1", {
        template: "admin_home",
        permissions: new Set([PERMISSIONS.STOREFRONT_VIEW]),
      });

      const shellProps = (
        result.shell as { elements: Record<string, { props: Record<string, unknown> }> }
      ).elements.shell.props;
      expect(shellProps.accountItems).toEqual([]);
    } finally {
      ADMIN_ROUTE_PERMISSIONS.account_security = original;
    }
  });

  it("does not rebuild account nav from a legacy raw href", async () => {
    // A shell stored before L59 still carries the single href. The edge no longer normalises it: the dead compatibility
    // surface is gone, and the client's catalogue schema no longer accepts the prop either. A stale document therefore
    // shows no account section (and needs a re-seed/reconcile), rather than a link no permission rule ever saw.
    const legacyShell = {
      root: "shell",
      elements: {
        shell: {
          type: "AdminShell",
          props: {
            title: "Admin",
            navItems: [{ id: "home", href: "/admin" }],
            accountSecurityHref: "/admin/settings/security",
          },
        },
      },
    };
    const service = createProjectionService({ pageSpec, shellSpec: legacyShell });

    const result = await service.getSchema("org-1", {
      template: "admin_home",
      permissions: new Set([PERMISSIONS.STOREFRONT_VIEW]),
    });

    const shellProps = (
      result.shell as { elements: Record<string, { props: Record<string, unknown> }> }
    ).elements.shell.props;
    expect(shellProps.accountItems).toBeUndefined();
  });
});

describe("public readiness gate", () => {
  const notReady = (
    reason: "missing" | "inactive" | "excluded" | "not_ready" | "no_default" = "not_ready",
  ) => ({
    status: vi.fn(async () => ({ ready: false as const, reason })),
  });

  it("answers 404 for a public storefront URL when the tenant is not ready", async () => {
    const readiness = notReady("not_ready");
    const { service } = createService(undefined, "content-1", undefined, readiness);

    await expect(service.getSchema("org-1", { url: "/products/sku-1" })).rejects.toMatchObject({
      code: "NOT_FOUND",
      httpStatus: 404,
    });
    expect(readiness.status).toHaveBeenCalledWith("org-1");
  });

  it("answers 404 for a public page when no explicit default is configured", async () => {
    const readiness = notReady("no_default");
    const { service } = createService(undefined, null, undefined, readiness);
    // A template render with no URL is still a public storefront page when the template is `home`.
    await expect(service.getSchema("org-1", { template: "home" })).rejects.toMatchObject({
      code: "NOT_FOUND",
      httpStatus: 404,
    });
  });

  it("keeps login, signup, no_access and account templates reachable while not ready", async () => {
    const readiness = notReady("not_ready");
    const { service } = createService(undefined, null, undefined, readiness);
    for (const template of [
      "login",
      "signup",
      "no_access",
      "account_security",
      "account_notifications",
      "account_communication_preferences",
    ]) {
      await expect(service.getSchema("org-1", { template })).resolves.toBeTruthy();
    }
    expect(readiness.status).not.toHaveBeenCalled();
  });

  it("exempts the proven editor/preview lanes and renders genuine product templates through exempt URLs", async () => {
    const readiness = notReady("not_ready");
    const { service } = createService(undefined, null, undefined, readiness);
    // A projected permission set carrying draft authority is the editor lane.
    await expect(
      service.getSchema("org-1", {
        url: "/products/sku-1",
        edit: true,
        permissions: new Set([PERMISSIONS.CONTENT_DRAFT_WRITE]),
      }),
    ).resolves.toBeTruthy();
    // An unprojected authoring call (permissions omitted) is the editor lane's own contract.
    await expect(
      service.getSchema("org-1", { url: "/products/sku-1", edit: true }),
    ).resolves.toBeTruthy();
    await expect(
      service.getSchema("org-1", { url: "/products/sku-1", previewEnvironment: "preview" }),
    ).resolves.toBeTruthy();

    // Genuine product renders: the URL names the product namespace and the matching product template
    // renders through the route-miss fallback (no tenant route exists at a reserved product path).
    const missingRoute: RouteResolution = {
      kind: "not_found",
      locale: "en-US",
      path: "/login",
      reason: "missing_route",
    };
    const product = createService(undefined, null, missingRoute, readiness).service;
    await expect(
      product.getSchema("org-1", { url: "/login", template: "login" }),
    ).resolves.toBeTruthy();
    await expect(
      product.getSchema("org-1", { url: "/signup", template: "signup" }),
    ).resolves.toBeTruthy();
    await expect(
      product.getSchema("org-1", { url: "/auth/callback", template: "login" }),
    ).resolves.toBeTruthy();
    await expect(
      product.getSchema("org-1", { url: "/account/security", template: "account_security" }),
    ).resolves.toBeTruthy();
    await expect(
      product.getSchema("org-1", {
        url: "/account/notifications/settings",
        template: "account_notifications",
      }),
    ).resolves.toBeTruthy();
    expect(readiness.status).not.toHaveBeenCalled();
  });

  it("does not let a caller-supplied template exempt a resolved public URL", async () => {
    const readiness = notReady("not_ready");
    const { service } = createService(undefined, null, undefined, readiness);
    // The URL drives resolution: `/` is a public storefront page, and `template=login` is only a
    // fallback, never evidence that this is an auth render.
    for (const template of ["login", "signup", "no_access", "account_security", "visual_editor"]) {
      await expect(service.getSchema("org-1", { url: "/", template })).rejects.toMatchObject({
        code: "NOT_FOUND",
        httpStatus: 404,
      });
    }
    expect(readiness.status).toHaveBeenCalled();
  });

  it("gates tenant routes in broader /auth and /account namespaces, and public form pages", async () => {
    const readiness = notReady("not_ready");
    const { service } = createService(undefined, null, undefined, readiness);
    // Only the declared product paths are reserved; a tenant may publish these as ordinary pages.
    for (const url of [
      "/auth",
      "/auth/tenant-page",
      "/account",
      "/account/profile",
      "/f/contact",
    ]) {
      await expect(service.getSchema("org-1", { url })).rejects.toMatchObject({
        code: "NOT_FOUND",
        httpStatus: 404,
      });
    }
    // Public form pages are public site content and are gated like any other public page.
    await expect(service.getSchema("org-1", { template: "form_page" })).rejects.toMatchObject({
      code: "NOT_FOUND",
      httpStatus: 404,
    });
  });

  it("does not exempt edit mode for a caller whose projected permissions lack draft authority", async () => {
    const readiness = notReady("not_ready");
    const { service } = createService(undefined, null, undefined, readiness);
    // Anonymous / non-draft callers have an empty projected set: edit is not evidence of the editor lane.
    await expect(
      service.getSchema("org-1", { url: "/products/sku-1", edit: true, permissions: new Set() }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", httpStatus: 404 });
    await expect(
      service.getSchema("org-1", {
        url: "/products/sku-1",
        edit: true,
        permissions: new Set([PERMISSIONS.STOREFRONT_VIEW]),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", httpStatus: 404 });
  });

  describe("exempt URL with route-miss fallback", () => {
    const missingRoute: RouteResolution = {
      kind: "not_found",
      locale: "en-US",
      path: "/login",
      reason: "missing_route",
    };

    it("does not render a caller-supplied non-product template through an exempt URL for a not-ready tenant", async () => {
      const readiness = notReady("not_ready");
      const { service } = createService(undefined, null, missingRoute, readiness);

      // The URL exemption proves a product namespace; it does not let the caller render `home`
      // (tenant content) by passing both the exempt URL and a template.
      for (const url of [
        "/login",
        "/signup",
        "/auth/callback",
        "/account/security",
        "/account/notifications/settings",
        "/admin",
        "/admin/tenants",
      ]) {
        await expect(service.getSchema("org-1", { url, template: "home" })).rejects.toMatchObject({
          code: "NOT_FOUND",
          httpStatus: 404,
        });
      }
      // A contentRef does not rescue the bypass, and the gate answers 404 before any content merge.
      await expect(
        service.getSchema("org-1", {
          url: "/admin",
          template: "home",
          contentRef: "product:p1",
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND", httpStatus: 404 });
    });

    it("does not let a no-default tenant use the fallback with a contentRef either", async () => {
      const readiness = notReady("no_default");
      const { service } = createService(undefined, null, missingRoute, readiness);

      await expect(
        service.getSchema("org-1", {
          url: "/login",
          template: "home",
          contentRef: "product:p1",
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND", httpStatus: 404 });
    });

    it("keeps genuine product template fallbacks working for a not-ready tenant", async () => {
      const readiness = notReady("not_ready");
      const { service } = createService(undefined, null, missingRoute, readiness);
      const genuine: Array<[string, string]> = [
        ["/login", "login"],
        ["/auth/callback", "login"],
        ["/signup", "signup"],
        ["/account/security", "account_security"],
        ["/account/notifications", "account_notifications"],
        ["/account/communication-preferences", "account_communication_preferences"],
      ];
      for (const [url, template] of genuine) {
        await expect(service.getSchema("org-1", { url, template })).resolves.toBeTruthy();
      }
    });

    it("gates a legacy tenant route or redirect resolved under an exempt URL", async () => {
      const readiness = notReady("not_ready");
      const legacyRoute: RouteResolution = {
        kind: "route",
        route: {
          routeId: "legacy-login-route",
          path: "/login",
          layoutRef: "home",
          contentRef: "product:p1",
          locale: "en-US",
        },
        locale: "en-US",
        path: "/login",
        canonicalUrl: "/login",
      };
      const legacy = createService(undefined, null, legacyRoute, readiness);
      await expect(legacy.service.getSchema("org-1", { url: "/login" })).rejects.toMatchObject({
        code: "NOT_FOUND",
        httpStatus: 404,
      });

      const redirect: RouteResolution = {
        kind: "redirect",
        to: "/",
        status: 301,
        reason: "canonical",
        locale: "en-US",
        path: "/login",
      };
      const redirected = createService(undefined, null, redirect, readiness);
      await expect(redirected.service.getSchema("org-1", { url: "/login" })).rejects.toMatchObject({
        code: "NOT_FOUND",
        httpStatus: 404,
      });
    });

    it("keeps the old fallback behaviour for a ready tenant", async () => {
      const { service } = createService(undefined, null, missingRoute);
      await expect(
        service.getSchema("org-1", { url: "/login", template: "home" }),
      ).resolves.toBeTruthy();
    });
  });

  it("exempts the platform org from the public gate", async () => {
    const previous = process.env.PLATFORM_ORG_ID;
    process.env.PLATFORM_ORG_ID = "platform-org";
    try {
      const readiness = notReady("not_ready");
      const { service } = createService(undefined, null, undefined, readiness);
      await expect(service.getSchema("platform-org", { url: "/" })).resolves.toBeTruthy();
      expect(readiness.status).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.PLATFORM_ORG_ID;
      else process.env.PLATFORM_ORG_ID = previous;
    }
  });

  it("serves a ready tenant with a non-English default unprefixed in that locale", async () => {
    const { service } = createService(undefined, null, {
      kind: "route",
      route: {
        routeId: "route-fr",
        path: "/",
        layoutRef: "home",
        contentRef: null,
        locale: "fr-CA",
      },
      locale: "fr-CA",
      path: "/",
      canonicalUrl: "/",
    });
    const result = await service.getSchema("org-1", { url: "/" });
    expect(result.requestContext.locale).toBe("fr-CA");
  });
});
