import { strictEdgeSchemaResponseSchema } from "@noname/contracts";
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

const sessionId = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";
const decisionId = "0ac94ef7-22b0-4a0d-8e5b-56c0d8a58f5c";
const membership = {
  orgId: "org-1",
  userId: "user-1",
  audienceKey: "recent_buyer",
  sourceActivityId: "commerce.order.paid:cart-1",
  definitionVersion: 3,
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

function createService(analyticsOverride?: Partial<AnalyticsService>) {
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
        contentRef: null,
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
    async resolveByUrl() {
      return {
        pageId: "page-id-not-the-route-key",
        layoutRef: "product",
        contentRef: "",
        locale: "en-US",
      };
    },
  } as unknown as PageTreeService;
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
    service: createEdgeService(layout, content, tenantSettings, audiences, flags, analytics, pages),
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
