import { PERMISSIONS, type WriteAudit } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import type { AgentDraftDTO } from "./draft/ports";
import {
  canPreviewAgentPage,
  canPublishAgentPage,
  createAgentPagePublisher,
  selectAgentPageDrafts,
} from "./page-publish";
import type { AgentTaskDTO } from "./ports";

const AUDIT: WriteAudit = {
  actorType: "human",
  actorId: "user-1",
  onBehalfOf: null,
} as never;

function task(overrides: Partial<AgentTaskDTO> = {}): AgentTaskDTO {
  return {
    id: "run-1",
    orgId: "org-1",
    type: "orchestrate",
    status: "completed",
    prompt: "Build a landing page for a community pottery studio",
    input: { pageAddress: { path: "/pottery", locale: "en-US" } },
    output: null,
    error: null,
    model: null,
    providerId: null,
    credentialId: null,
    funding: null,
    tokens: null,
    registeredAgentId: "agent-1",
    createdBy: null,
    approvedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-12-23T00:00:00Z"),
    updatedAt: new Date("2026-12-23T00:00:00Z"),
    heartbeatAt: null,
    ...overrides,
  };
}

function draft(
  overrides: Partial<AgentDraftDTO> & Pick<AgentDraftDTO, "id" | "kind">,
): AgentDraftDTO {
  return {
    orgId: "org-1",
    taskId: "run-1",
    registeredAgentId: "agent-1",
    agentType: "site_builder",
    status: "applied",
    summary: `${overrides.kind} proposal`,
    payload:
      overrides.kind === "content"
        ? { operation: "create", contentType: "product", locale: "en-US", data: {} }
        : { operation: "create", templateName: "pottery", spec: { root: "main", elements: {} } },
    baseHash: null,
    appliedRef: overrides.kind === "layout" ? "layout-doc" : "content-doc",
    applyClaimedAt: null,
    createdBy: null,
    approvedBy: null,
    appliedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-12-23T00:00:00Z"),
    updatedAt: new Date("2026-12-23T00:00:00Z"),
    ...overrides,
  };
}

function setup() {
  const layout = {
    get: vi.fn(async () => ({
      id: "layout-doc",
      orgId: "org-1",
      type: "layout",
      key: "pottery",
      status: "draft",
      data: {},
    })),
    publish: vi.fn(async () => ({
      id: "layout-doc",
      orgId: "org-1",
      type: "layout",
      key: "pottery",
      status: "published",
      data: {},
    })),
  };
  const content = {
    findById: vi.fn(async () => ({
      id: "content-doc",
      orgId: "org-1",
      type: "product",
      key: "content-doc",
      status: "draft",
      revision: 7,
      data: {},
    })),
    publish: vi.fn(async () => ({ publishedLocales: ["en-US"], sharedPublished: true })),
  };
  const routes = {
    resolveUrl: vi.fn(async () => ({
      kind: "not_found",
      locale: "en-US",
      path: "/pottery",
      reason: "missing_route",
    })),
    createRoute: vi.fn(async (_orgId: string, input: Record<string, unknown>) => ({
      id: "route-1",
      orgId: "org-1",
      type: "route",
      key: "route-1",
      status: "published",
      data: {
        path: input.path,
        locale: input.locale,
        layoutRef: input.layoutRef,
        contentRef: input.contentRef,
      },
    })),
  };
  const tenantSettings = {
    get: vi.fn(async () => ({ locales: ["en-US"], defaultLocale: "en-US" })),
  };
  const publisher = createAgentPagePublisher({
    layout: layout as never,
    content: content as never,
    routes: routes as never,
    tenantSettings: tenantSettings as never,
  });
  return { publisher, layout, content, routes, tenantSettings };
}

const DRAFTS = [
  draft({ id: "layout-draft", kind: "layout" }),
  draft({ id: "content-draft", kind: "content" }),
];

describe("selectAgentPageDrafts", () => {
  it("selects one layout and an optional content draft, ignoring rejected drafts", () => {
    expect(
      selectAgentPageDrafts([
        draft({ id: "layout-draft", kind: "layout" }),
        draft({ id: "content-draft", kind: "content", status: "rejected" }),
        draft({ id: "machine-draft", kind: "machine", status: "rejected" }),
      ]),
    ).toMatchObject({
      ok: true,
      layout: { id: "layout-draft" },
      content: null,
    });
  });

  it.each([
    [[], "no layout draft"],
    [
      [draft({ id: "layout-1", kind: "layout" }), draft({ id: "layout-2", kind: "layout" })],
      "more than one layout",
    ],
    [
      [
        draft({ id: "layout-1", kind: "layout" }),
        draft({ id: "content-1", kind: "content" }),
        draft({ id: "content-2", kind: "content" }),
      ],
      "more than one content",
    ],
  ])("refuses a draft set that is not one page", (drafts, reason) => {
    const result = selectAgentPageDrafts(drafts);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain(reason);
  });

  it("refuses update drafts: the page flow creates a new page", () => {
    const result = selectAgentPageDrafts([
      draft({
        id: "layout-1",
        kind: "layout",
        payload: { operation: "update", templateName: "pottery", spec: {} },
      }),
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("newly created");
  });
});

describe("createAgentPagePublisher", () => {
  it("publishes layout and content before creating the route", async () => {
    const { publisher, layout, content, routes, tenantSettings } = setup();

    const result = await publisher.publishPage({
      orgId: "org-1",
      task: task(),
      drafts: DRAFTS,
      audit: AUDIT,
    });

    expect(layout.get).toHaveBeenCalledWith("org-1", "layout-doc");
    expect(layout.publish).toHaveBeenCalledWith("org-1", "layout-doc", AUDIT);
    expect(content.publish).toHaveBeenCalledWith("org-1", "product", "content-doc", {
      locales: ["en-US"],
      expectedRevision: 7,
      audit: AUDIT,
    });
    expect(routes.resolveUrl).toHaveBeenCalledWith("org-1", "/pottery", { redirects: false });
    expect(routes.createRoute).toHaveBeenCalledWith("org-1", {
      path: "/pottery",
      locale: "en-US",
      layoutRef: "pottery",
      contentRef: "product:content-doc",
    });
    expect(layout.publish.mock.invocationCallOrder[0]).toBeLessThan(
      content.publish.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
    expect(content.publish.mock.invocationCallOrder[0]).toBeLessThan(
      routes.createRoute.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
    expect(tenantSettings.get).toHaveBeenCalledWith("org-1");
    expect(result).toEqual({
      runId: "run-1",
      path: "/pottery",
      locale: "en-US",
      layoutId: "layout-doc",
      layoutRef: "pottery",
      contentRef: "product:content-doc",
      routeId: "route-1",
      layoutPublished: true,
      contentPublished: true,
    });
  });

  it("can publish a layout-only page", async () => {
    const { publisher, content, routes } = setup();
    const result = await publisher.publishPage({
      orgId: "org-1",
      task: task(),
      drafts: [draft({ id: "layout-draft", kind: "layout" })],
      audit: AUDIT,
    });

    expect(content.publish).not.toHaveBeenCalled();
    expect(routes.createRoute).toHaveBeenCalledWith("org-1", {
      path: "/pottery",
      locale: "en-US",
      layoutRef: "pottery",
      contentRef: null,
    });
    expect(result.contentRef).toBeNull();
    expect(result.contentPublished).toBe(false);
  });

  it("refuses a run without a planned page address before any write", async () => {
    const { publisher, layout, content, routes } = setup();
    await expect(
      publisher.publishPage({
        orgId: "org-1",
        task: task({ input: {} }),
        drafts: DRAFTS,
        audit: AUDIT,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "pageAddress" } });
    expect(layout.publish).not.toHaveBeenCalled();
    expect(content.publish).not.toHaveBeenCalled();
    expect(routes.createRoute).not.toHaveBeenCalled();
  });

  it("refuses drafts that have not been applied before any write", async () => {
    const { publisher, layout, content, routes } = setup();
    await expect(
      publisher.publishPage({
        orgId: "org-1",
        task: task(),
        drafts: [draft({ id: "layout-draft", kind: "layout", status: "approved" })],
        audit: AUDIT,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(layout.publish).not.toHaveBeenCalled();
    expect(content.publish).not.toHaveBeenCalled();
    expect(routes.createRoute).not.toHaveBeenCalled();
  });

  it("checks the address conflict before publishing the layout or content", async () => {
    const { publisher, layout, content, routes } = setup();
    routes.resolveUrl.mockResolvedValue({
      kind: "route",
      locale: "en-US",
      route: { routeId: "existing-route" },
    } as never);
    await expect(
      publisher.publishPage({
        orgId: "org-1",
        task: task(),
        drafts: DRAFTS,
        audit: AUDIT,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(layout.publish).not.toHaveBeenCalled();
    expect(content.publish).not.toHaveBeenCalled();
    expect(routes.createRoute).not.toHaveBeenCalled();
  });

  it("refuses a locale the tenant has not enabled", async () => {
    const { publisher, layout, content, routes, tenantSettings } = setup();
    tenantSettings.get.mockResolvedValue({ locales: ["fr-CA"], defaultLocale: "fr-CA" });
    await expect(
      publisher.publishPage({
        orgId: "org-1",
        task: task(),
        drafts: DRAFTS,
        audit: AUDIT,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(layout.publish).not.toHaveBeenCalled();
    expect(content.publish).not.toHaveBeenCalled();
    expect(routes.createRoute).not.toHaveBeenCalled();
  });

  it("refuses to create a route before the run has completed", async () => {
    const { publisher, layout, content, routes } = setup();
    await expect(
      publisher.publishPage({
        orgId: "org-1",
        task: task({ status: "running" }),
        drafts: DRAFTS,
        audit: AUDIT,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(layout.publish).not.toHaveBeenCalled();
    expect(content.publish).not.toHaveBeenCalled();
    expect(routes.createRoute).not.toHaveBeenCalled();
  });

  it("requires the content port only when there is a content draft", async () => {
    const { layout, routes, tenantSettings } = setup();
    const publisher = createAgentPagePublisher({
      layout: layout as never,
      routes: routes as never,
      tenantSettings: tenantSettings as never,
    });
    await expect(
      publisher.publishPage({
        orgId: "org-1",
        task: task(),
        drafts: DRAFTS,
        audit: AUDIT,
      }),
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  it("refuses an update layout draft before publishing anything", async () => {
    const { publisher, layout, content, routes } = setup();
    await expect(
      publisher.publishPage({
        orgId: "org-1",
        task: task(),
        drafts: [
          draft({
            id: "layout-draft",
            kind: "layout",
            payload: { operation: "update", templateName: "pottery", spec: {} },
          }),
          draft({ id: "content-draft", kind: "content" }),
        ],
        audit: AUDIT,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(layout.publish).not.toHaveBeenCalled();
    expect(content.publish).not.toHaveBeenCalled();
    expect(routes.createRoute).not.toHaveBeenCalled();
  });

  it("refuses a content draft authored in another locale before publishing", async () => {
    const { publisher, layout, content, routes } = setup();
    await expect(
      publisher.publishPage({
        orgId: "org-1",
        task: task(),
        drafts: [
          draft({ id: "layout-draft", kind: "layout" }),
          draft({
            id: "content-draft",
            kind: "content",
            payload: { operation: "create", contentType: "product", locale: "fr-FR", data: {} },
          }),
        ],
        audit: AUDIT,
      }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "contentDraft.locale" },
    });
    expect(layout.publish).not.toHaveBeenCalled();
    expect(content.publish).not.toHaveBeenCalled();
    expect(routes.createRoute).not.toHaveBeenCalled();
  });

  it("checks a non-default locale for an exact published route", async () => {
    const { publisher, layout, routes, tenantSettings } = setup();
    tenantSettings.get.mockResolvedValue({ locales: ["en-US", "fr-FR"], defaultLocale: "en-US" });
    routes.resolveUrl.mockResolvedValue({
      kind: "route",
      locale: "en-US",
      route: { routeId: "default-locale-route" },
    } as never);
    const address = await publisher.checkPageAddress({
      orgId: "org-1",
      pageAddress: { path: "//pottery/", locale: "fr-fr" },
    });
    expect(address).toEqual({ path: "/pottery", locale: "fr-FR" });
    expect(routes.resolveUrl).toHaveBeenCalledWith("org-1", "/fr-fr/pottery", {
      redirects: false,
    });
    expect(layout.publish).not.toHaveBeenCalled();
    expect(routes.createRoute).not.toHaveBeenCalled();
  });

  it("refuses a reserved platform address at address preflight", async () => {
    const { publisher } = setup();
    await expect(
      publisher.checkPageAddress({
        orgId: "org-1",
        pageAddress: { path: "/admin/settings", locale: "en-US" },
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "pageAddress.path" } });
  });

  it("preflights a live conflict for an exact locale", async () => {
    const { publisher, routes } = setup();
    routes.resolveUrl.mockResolvedValue({
      kind: "route",
      locale: "en-US",
      route: { routeId: "existing-route" },
    } as never);
    await expect(
      publisher.checkPageAddress({
        orgId: "org-1",
        pageAddress: { path: "/pottery", locale: "en-US" },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("resolves preview refs from the run's applied drafts", async () => {
    const { publisher } = setup();
    await expect(
      publisher.resolvePreviewPage({ orgId: "org-1", task: task(), drafts: DRAFTS }),
    ).resolves.toEqual({
      runId: "run-1",
      path: "/pottery",
      locale: "en-US",
      layoutRef: "pottery",
      contentRef: "product:content-doc",
    });
  });
});

describe("canPublishAgentPage", () => {
  const COMPLETE_PERMISSIONS = [
    PERMISSIONS.LAYOUT_PUBLISH,
    PERMISSIONS.CONTENT_PUBLISH,
    PERMISSIONS.PAGE_DRAFT_WRITE,
  ] as const;

  it("requires a completed run, applied page drafts, enabled publisher and publish permissions", () => {
    const base = {
      task: task(),
      drafts: DRAFTS,
      permissions: COMPLETE_PERMISSIONS,
      canReview: true,
      enabled: true,
    };
    expect(canPublishAgentPage(base)).toBe(true);
    expect(canPublishAgentPage({ ...base, enabled: false })).toBe(false);
    expect(canPublishAgentPage({ ...base, canReview: false })).toBe(false);
    expect(canPublishAgentPage({ ...base, task: task({ status: "running" }) })).toBe(false);
    expect(canPublishAgentPage({ ...base, task: task({ input: {} }) })).toBe(false);
    expect(
      canPublishAgentPage({
        ...base,
        drafts: [draft({ id: "layout-draft", kind: "layout", status: "approved" })],
      }),
    ).toBe(false);
    const missingLocale = draft({
      id: "content-draft",
      kind: "content",
      payload: { operation: "create", contentType: "product", data: {} },
    });
    const frenchTask = task({ input: { pageAddress: { path: "/pottery", locale: "fr-CA" } } });
    const frenchBase = {
      ...base,
      task: frenchTask,
      drafts: [draft({ id: "layout-draft", kind: "layout" }), missingLocale],
    };
    expect(canPublishAgentPage({ ...frenchBase, defaultLocale: "fr-CA" })).toBe(true);
    expect(canPublishAgentPage({ ...frenchBase, defaultLocale: "en-US" })).toBe(false);
    expect(canPublishAgentPage(frenchBase)).toBe(false);
    expect(
      canPublishAgentPage({
        ...base,
        task: task({ input: { pageAddress: { path: "/pottery", locale: "en-US" } } }),
        drafts: [draft({ id: "layout-draft", kind: "layout" }), missingLocale],
      }),
    ).toBe(true);
    expect(
      canPublishAgentPage({
        ...base,
        permissions: [PERMISSIONS.LAYOUT_PUBLISH, PERMISSIONS.PAGE_DRAFT_WRITE],
      }),
    ).toBe(false);
    expect(
      canPublishAgentPage({
        ...base,
        drafts: [
          draft({
            id: "layout-draft",
            kind: "layout",
            payload: { operation: "update", templateName: "pottery", spec: {} },
          }),
        ],
      }),
    ).toBe(false);
    expect(
      canPublishAgentPage({
        ...base,
        drafts: [
          draft({ id: "layout-draft", kind: "layout" }),
          draft({
            id: "content-draft",
            kind: "content",
            payload: { operation: "create", contentType: "product", locale: "fr-FR", data: {} },
          }),
        ],
      }),
    ).toBe(false);
  });
});

describe("canPreviewAgentPage", () => {
  const DRAFT_PERMISSIONS = [
    PERMISSIONS.LAYOUT_DRAFT_WRITE,
    PERMISSIONS.CONTENT_DRAFT_WRITE,
  ] as const;

  it("requires the applied draft set and both draft permissions", () => {
    const base = {
      task: task(),
      drafts: DRAFTS,
      permissions: DRAFT_PERMISSIONS,
      enabled: true,
    };
    expect(canPreviewAgentPage(base)).toBe(true);
    expect(canPreviewAgentPage({ ...base, permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE] })).toBe(
      false,
    );
    expect(
      canPreviewAgentPage({
        ...base,
        drafts: [draft({ id: "layout-draft", kind: "layout", status: "approved" })],
      }),
    ).toBe(false);
    expect(canPreviewAgentPage({ ...base, task: task({ status: "running" }) })).toBe(false);
    expect(canPreviewAgentPage({ ...base, task: task({ input: {} }) })).toBe(false);
    expect(canPreviewAgentPage({ ...base, enabled: false })).toBe(false);
    expect(
      canPreviewAgentPage({
        ...base,
        drafts: [
          draft({ id: "layout-draft", kind: "layout" }),
          draft({
            id: "content-draft",
            kind: "content",
            payload: { operation: "create", contentType: "product", locale: "fr-FR", data: {} },
          }),
        ],
      }),
    ).toBe(false);
    const missingLocale = draft({
      id: "content-draft",
      kind: "content",
      payload: { operation: "create", contentType: "product", data: {} },
    });
    const frenchBase = {
      ...base,
      task: task({ input: { pageAddress: { path: "/pottery", locale: "fr-CA" } } }),
      drafts: [draft({ id: "layout-draft", kind: "layout" }), missingLocale],
    };
    expect(canPreviewAgentPage({ ...frenchBase, defaultLocale: "fr-CA" })).toBe(true);
    expect(canPreviewAgentPage({ ...frenchBase, defaultLocale: "en-US" })).toBe(false);
    expect(canPreviewAgentPage(frenchBase)).toBe(false);
    expect(
      canPreviewAgentPage({
        ...base,
        task: task({ input: { pageAddress: { path: "/pottery", locale: "en-US" } } }),
        drafts: [draft({ id: "layout-draft", kind: "layout" }), missingLocale],
      }),
    ).toBe(true);
  });
});
