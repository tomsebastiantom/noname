import { zitadelProjectRolesClaimKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthorizationPort } from "../../../../kernel/auth/ports";
import type { DocumentService, DocumentStorage } from "../../../../kernel/documents/ports";
import { orgMiddleware } from "../../../../platform/org";
import { installTestJwks, signTestToken } from "../../../auth/testing/test-tokens";
import type { AssetBinaryStorage } from "../../assets/binary";
import { createDocumentsRoutes } from "../api";

/**
 * The route family is separate from authored `page` content: `PUT /api/documents/page/:id` still reaches the content
 * update, while routes live at `/api/documents/routes` and their literal `resolve` path is matched before `:id`.
 */

vi.mock("../../../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: vi.fn(() => "proj-123"),
}));

installTestJwks();

const ORG = "org-1";
const ROUTE_ID = "route-row-1";
const PAGE_CONTENT_ID = "4f1a698b-da6a-4cc4-84eb-024fe80148b9";

function adminToken(): string {
  return signTestToken({
    sub: "user-admin",
    [zitadelProjectRolesClaimKey("proj-123")]: { admin: {} },
  });
}

const mockAssetBinary: AssetBinaryStorage = {
  put: vi.fn(async () => ({ key: "assets/v1/org-1/original", digest: "a".repeat(64) })),
  signedUrl: vi.fn(() => "https://s3.test/private?sig=test"),
  deliveryUrl: vi.fn((key: string) => `https://cdn.test/${key}`),
  promote: vi.fn(async () => undefined),
};

function documentRow(id: string, type: string, data: Record<string, unknown>) {
  return {
    id,
    orgId: ORG,
    type,
    key: id,
    version: 1,
    schemaVersion: 1,
    segment: "default",
    environment: "live" as const,
    snapshotId: null,
    status: "published" as const,
    revision: 1,
    baseVersion: null,
    data,
    meta: {},
    collectionId: null,
    createdAt: "2026-12-09T16:00:45.367Z",
    updatedAt: "2026-12-09T16:00:45.367Z",
  };
}

const ROUTE = documentRow(ROUTE_ID, "route", {
  path: "/about",
  locale: "en-US",
  layoutRef: "home",
  contentRef: null,
});

function mockStorage(): DocumentStorage {
  return {
    findDocumentById: vi.fn(async (_orgId: string, id: string) =>
      id === ROUTE_ID || id === PAGE_CONTENT_ID ? documentRow(id, "route", ROUTE.data) : null,
    ),
    findCollectionSlug: vi.fn(async () => null),
    listDocumentOps: vi.fn(async () => []),
  } as unknown as DocumentStorage;
}

function mockAuthorization(): AuthorizationPort {
  return {
    check: vi.fn(async () => true),
    grant: vi.fn(),
    revoke: vi.fn(),
    listDirectUserEditors: vi.fn(async () => []),
    listDirectUserPublishers: vi.fn(async () => []),
    listRelationTuples: vi.fn(async () => []),
  } as unknown as AuthorizationPort;
}

function testApp() {
  const content = {
    create: vi.fn(),
    findByType: vi.fn(async () => []),
    search: vi.fn(async () => []),
    findById: vi.fn(async () => null),
    resolve: vi.fn(async () => null),
    updateById: vi.fn(
      async (_orgId: string, type: string, id: string, body: Record<string, unknown>) =>
        documentRow(id, type, body),
    ),
    deleteById: vi.fn(),
    publish: vi.fn(),
  };
  const routes = {
    resolveByUrl: vi.fn(async () => ({
      routeId: ROUTE_ID,
      path: "/about",
      locale: "en-US",
      layoutRef: "home",
      contentRef: null,
    })),
    listRoutes: vi.fn(async () => [ROUTE]),
    getRoute: vi.fn(async (_orgId: string, id: string) => (id === ROUTE_ID ? ROUTE : null)),
    createRoute: vi.fn(async (_orgId: string, input: Record<string, unknown>) => ({
      ...ROUTE,
      data: { path: "/about", locale: "en-US", layoutRef: "home", contentRef: null, ...input },
    })),
    updateRoute: vi.fn(async (_orgId: string, _id: string, input: Record<string, unknown>) => ({
      ...ROUTE,
      data: { ...ROUTE.data, ...input },
    })),
    deleteRoute: vi.fn(async () => undefined),
  };
  const service = { content, routes } as unknown as DocumentService;
  const app = new Hono();
  app.use("*", orgMiddleware);
  app.route(
    "/api/documents",
    createDocumentsRoutes(service, mockStorage(), mockAssetBinary, mockAuthorization()),
  );
  return { app, content, routes };
}

function authHeaders(): Record<string, string> {
  return {
    "x-org-id": ORG,
    Authorization: `Bearer ${adminToken()}`,
    "Content-Type": "application/json",
  };
}

describe("route API", () => {
  beforeEach(() => {
    vi.stubEnv("ZITADEL_PROJECT_ID", "proj-123");
    vi.clearAllMocks();
  });

  it("keeps the authored page content update on the content service", async () => {
    const { app, content, routes } = testApp();
    const body = { title: { "en-US": "Authored page" } };
    const res = await app.request(`/api/documents/page/${PAGE_CONTENT_ID}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(body),
    });

    expect(res.status).toBe(200);
    expect(content.updateById).toHaveBeenCalledTimes(1);
    expect(content.updateById).toHaveBeenCalledWith(
      ORG,
      "page",
      PAGE_CONTENT_ID,
      body,
      expect.objectContaining({ audit: expect.anything() }),
    );
    expect(routes.updateRoute).not.toHaveBeenCalled();
    expect(routes.createRoute).not.toHaveBeenCalled();
  });

  it("lists, creates, reads, updates and deletes routes through `/routes`", async () => {
    const { app, routes } = testApp();

    const list = await app.request("/api/documents/routes", { headers: authHeaders() });
    expect(list.status).toBe(200);
    expect(routes.listRoutes).toHaveBeenCalledWith(ORG);

    const create = await app.request("/api/documents/routes", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        path: "/about",
        locale: "en-US",
        layoutRef: "home",
        contentRef: null,
      }),
    });
    expect(create.status).toBe(201);
    expect(routes.createRoute).toHaveBeenCalledWith(ORG, {
      path: "/about",
      locale: "en-US",
      layoutRef: "home",
      contentRef: null,
    });

    const get = await app.request(`/api/documents/routes/${ROUTE_ID}`, { headers: authHeaders() });
    expect(get.status).toBe(200);
    expect(routes.getRoute).toHaveBeenCalledWith(ORG, ROUTE_ID);

    const update = await app.request(`/api/documents/routes/${ROUTE_ID}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify({ path: "/about-us", contentRef: "page:content-1" }),
    });
    expect(update.status).toBe(200);
    expect(routes.updateRoute).toHaveBeenCalledWith(ORG, ROUTE_ID, {
      path: "/about-us",
      contentRef: "page:content-1",
    });

    const remove = await app.request(`/api/documents/routes/${ROUTE_ID}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    expect(remove.status).toBe(200);
    expect(await remove.json()).toEqual({ deleted: true });
    expect(routes.deleteRoute).toHaveBeenCalledWith(ORG, ROUTE_ID);
  });

  it("resolves `routes/resolve` before the `:id` lookup and returns 404 for a missing id", async () => {
    const { app, routes } = testApp();
    const resolved = await app.request(
      "/api/documents/routes/resolve?path=%2Fabout%2F&locale=en-US",
      { headers: authHeaders() },
    );
    expect(resolved.status).toBe(200);
    expect(routes.resolveByUrl).toHaveBeenCalledWith(ORG, "/about/", "en-US");
    expect(routes.getRoute).not.toHaveBeenCalled();
    const payload = (await resolved.json()) as { data: { routeId: string; layoutRef: string } };
    expect(payload.data).toMatchObject({ routeId: ROUTE_ID, layoutRef: "home" });

    const missing = await app.request("/api/documents/routes/missing", { headers: authHeaders() });
    expect(missing.status).toBe(404);
    expect(routes.getRoute).toHaveBeenCalledWith(ORG, "missing");
  });
});
