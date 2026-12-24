import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY } from "../../../../platform/org";
import type { AgentDraftDTO } from "../../draft/ports";
import type { AgentTaskDTO } from "../../ports";
import { registerAgentPagePublishRoutes } from "./page-publish";

const { authState, audit, publishPage } = vi.hoisted(() => ({
  authState: { userId: "user-reviewer", permissions: [] as string[] },
  audit: vi.fn(async () => {}),
  publishPage: vi.fn(async () => ({
    runId: "run-1",
    path: "/pottery",
    locale: "en-US",
    layoutId: "layout-doc",
    layoutRef: "pottery",
    contentRef: "product:content-doc",
    routeId: "route-1",
    layoutPublished: true,
    contentPublished: true,
  })),
}));

vi.mock("../../../auth/http/middleware", () => ({
  requireAuthenticatedActor: vi.fn(async () => ({
    type: "human",
    userId: authState.userId,
    userToken: "token",
    orgId: "org-1",
    permissions: authState.permissions,
    verticalPermissions: [],
  })),
}));

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_ID = "44444444-4444-4444-8444-444444444444";

function task(overrides: Partial<AgentTaskDTO> = {}): AgentTaskDTO {
  return {
    id: RUN_ID,
    orgId: "org-1",
    type: "orchestrate",
    status: "completed",
    prompt: "Build a landing page",
    input: { pageAddress: { path: "/pottery", locale: "en-US" } },
    output: null,
    error: null,
    model: null,
    providerId: null,
    credentialId: null,
    funding: null,
    tokens: null,
    registeredAgentId: AGENT_ID,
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
  id: string,
  kind: "layout" | "content",
  overrides: Partial<AgentDraftDTO> = {},
): AgentDraftDTO {
  return {
    id,
    orgId: "org-1",
    taskId: RUN_ID,
    registeredAgentId: AGENT_ID,
    agentType: "site_builder",
    kind,
    status: "applied",
    summary: `${kind} proposal`,
    payload:
      kind === "content"
        ? { operation: "create", contentType: "product", locale: "en-US", data: {} }
        : { operation: "create", templateName: "pottery", spec: { root: "main", elements: {} } },
    baseHash: null,
    appliedRef: kind === "layout" ? "layout-doc" : "content-doc",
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

function app(
  options: { task?: AgentTaskDTO | null; drafts?: AgentDraftDTO[]; owner?: string } = {},
) {
  const drafts = options.drafts ?? [
    draft("layout-draft", "layout"),
    draft("content-draft", "content"),
  ];
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerAgentPagePublishRoutes(routes, {
    service: {
      get: vi.fn(async () => ("task" in options ? options.task : task())),
    } as never,
    registryStorage: {
      findById: vi.fn(async () => ({
        id: AGENT_ID,
        orgId: "org-1",
        slug: "site-builder",
        label: "Site builder",
        ownerUserId: options.owner ?? "user-reviewer",
        zitadelAgentUserId: null,
        allowedTools: [],
        agentType: "site_builder",
        createdAt: new Date("2026-12-23T00:00:00Z"),
      })),
    } as never,
    draftService: {
      list: vi.fn(async () => ({ items: drafts, nextCursor: null })),
      listAllForTask: vi.fn(async () => drafts),
    } as never,
    pagePublisher: { publishPage } as never,
    audit,
  });
  routes.onError((error, c) => {
    if (error instanceof DomainError) return c.json({ error: error.message }, error.httpStatus);
    throw error;
  });
  return { routes, drafts };
}

const COMPLETE_PERMISSIONS = [
  PERMISSIONS.AGENT_MANAGE,
  PERMISSIONS.LAYOUT_PUBLISH,
  PERMISSIONS.CONTENT_PUBLISH,
  PERMISSIONS.PAGE_DRAFT_WRITE,
];

describe("POST /runs/:runId/publish-page", () => {
  beforeEach(() => {
    authState.userId = "user-reviewer";
    authState.permissions = [...COMPLETE_PERMISSIONS];
    audit.mockClear();
    publishPage.mockClear();
  });

  it("publishes the run's page with the reviewer's audit and reports the route", async () => {
    const { routes, drafts } = app();
    const response = await routes.request(`/runs/${RUN_ID}/publish-page`, { method: "POST" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: {
        runId: "run-1",
        path: "/pottery",
        locale: "en-US",
        layoutId: "layout-doc",
        layoutRef: "pottery",
        contentRef: "product:content-doc",
        routeId: "route-1",
        layoutPublished: true,
        contentPublished: true,
      },
    });
    expect(publishPage).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        drafts,
        audit: expect.objectContaining({
          actorType: "human",
          actorId: "user-reviewer",
        }),
      }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "agent.page.published",
        subjectType: "agent_task",
        subjectId: RUN_ID,
        metadata: expect.objectContaining({ routeId: "route-1", path: "/pottery" }),
      }),
    );
  });

  it("refuses a viewer without the content publish permission before calling the publisher", async () => {
    authState.permissions = [
      PERMISSIONS.AGENT_MANAGE,
      PERMISSIONS.LAYOUT_PUBLISH,
      PERMISSIONS.PAGE_DRAFT_WRITE,
    ];
    const { routes } = app();
    const response = await routes.request(`/runs/${RUN_ID}/publish-page`, { method: "POST" });

    expect(response.status).toBe(403);
    expect(publishPage).not.toHaveBeenCalled();
  });

  it("refuses a run that has no layout draft", async () => {
    const { routes } = app({ drafts: [draft("content-draft", "content")] });
    const response = await routes.request(`/runs/${RUN_ID}/publish-page`, { method: "POST" });

    expect(response.status).toBe(400);
    expect(publishPage).not.toHaveBeenCalled();
  });

  it("refuses a viewer outside the review gate", async () => {
    authState.userId = "user-outsider";
    authState.permissions = [PERMISSIONS.LAYOUT_DRAFT_WRITE];
    const { routes } = app({ owner: "user-owner" });
    const response = await routes.request(`/runs/${RUN_ID}/publish-page`, { method: "POST" });

    expect(response.status).toBe(403);
    expect(publishPage).not.toHaveBeenCalled();
  });

  it("not-founds an unknown run", async () => {
    const { routes } = app({ task: null });
    const response = await routes.request(`/runs/${RUN_ID}/publish-page`, { method: "POST" });

    expect(response.status).toBe(404);
    expect(publishPage).not.toHaveBeenCalled();
  });
});
