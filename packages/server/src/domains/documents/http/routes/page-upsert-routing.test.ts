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
 * DEF-WALKH-1: `PUT /api/documents/page/:id` must reach the **content** service.
 *
 * The page-tree upsert used to be registered as `PUT /page/:pageKey`. Because Hono takes the first match and the page
 * routes were registered before the generic content routes, that handler captured every `page` content save: it wrote a
 * page-tree row (key = the content id, `data.contentRef` empty) and answered 200 while the content edit was lost. A
 * route may only own a path shape no other resource claims — `/:type/:id` is the generic content-entry update for a
 * registered content type — so the page upsert now lives at `PUT /routing/pages/:pageKey`, beside its read.
 *
 * These cases pin both halves: the content save reaches `content.updateById` for type `page` and writes no page-tree
 * row, and the routing/page-tree routes still serve their own paths.
 */

vi.mock("../../../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: vi.fn(() => "proj-123"),
}));

installTestJwks();

const ORG = "org-1";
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
    status: "draft" as const,
    baseVersion: null,
    data,
    meta: {},
    collectionId: null,
    createdAt: "2026-12-09T16:00:45.367Z",
    updatedAt: "2026-12-09T16:00:45.367Z",
  };
}

function mockStorage(): DocumentStorage {
  return {
    findDocumentById: vi.fn(async (_orgId: string, id: string) =>
      documentRow(id, "page", { title: { "en-US": "Welcome" } }),
    ),
    findCollectionSlug: vi.fn(async () => "marketing"),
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
    // The projection the panel reads after the save: the stored body is what the request carried.
    updateById: vi.fn(
      async (_orgId: string, type: string, id: string, body: Record<string, unknown>) =>
        documentRow(id, type, body),
    ),
    deleteById: vi.fn(),
    publish: vi.fn(),
  };
  const pages = {
    resolveByUrl: vi.fn(async () => null),
    getMainTree: vi.fn(async () => null),
    listRoutingPages: vi.fn(async () => []),
    getRoutingPage: vi.fn(async () => null),
    upsertMainTree: vi.fn(async () => documentRow("tree-1", "page_tree", { pages: [] })),
    upsertPage: vi.fn(async (_orgId: string, pageKey: string) =>
      documentRow(`page-${pageKey}`, "page", { contentRef: "" }),
    ),
  };
  const service = { content, pages } as unknown as DocumentService;
  const app = new Hono();
  app.use("*", orgMiddleware);
  app.route(
    "/api/documents",
    createDocumentsRoutes(service, mockStorage(), mockAssetBinary, mockAuthorization()),
  );
  return { app, content, pages };
}

function authHeaders(): Record<string, string> {
  return {
    "x-org-id": ORG,
    Authorization: `Bearer ${adminToken()}`,
    "Content-Type": "application/json",
  };
}

describe("DEF-WALKH-1: a page content save is not shadowed by the page-tree upsert", () => {
  beforeEach(() => {
    vi.stubEnv("ZITADEL_PROJECT_ID", "proj-123");
    vi.clearAllMocks();
  });

  it("sends PUT /api/documents/page/:id to content.updateById and writes no page-tree row", async () => {
    const { app, content, pages } = testApp();
    const body = { title: { "en-US": "Welcome (walk-h drift probe)" } };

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
    // The DEF-WALKH-1 symptom: the page-tree upsert turned the content id into a page key and wrote a junk row.
    expect(pages.upsertPage).not.toHaveBeenCalled();
    expect(pages.upsertMainTree).not.toHaveBeenCalled();

    // The response is the content document the service returns (its stored data), not a page-tree row.
    const payload = (await res.json()) as { data: { id: string; type: string; data: unknown } };
    expect(payload.data).toMatchObject({ id: PAGE_CONTENT_ID, type: "page", data: body });
  });

  it("serves the page-tree upsert on its own path, distinct from the content update", async () => {
    const { app, content, pages } = testApp();
    const body = { layoutRef: "home", contentRef: "page:content-1" };

    const res = await app.request("/api/documents/routing/pages/home", {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(body),
    });

    expect(res.status).toBe(200);
    expect(pages.upsertPage).toHaveBeenCalledWith(ORG, "home", body);
    expect(content.updateById).not.toHaveBeenCalled();
    const payload = (await res.json()) as { data: { type: string } };
    expect(payload.data.type).toBe("page");
  });

  it("keeps the page_tree routes on their own paths", async () => {
    const { app, pages } = testApp();

    const upsertTree = await app.request("/api/documents/page_tree/main", {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify({ pages: [] }),
    });
    expect(upsertTree.status).toBe(200);
    expect(pages.upsertMainTree).toHaveBeenCalledWith(ORG, []);

    const readTree = await app.request("/api/documents/page_tree/main", {
      headers: { "x-org-id": ORG, Authorization: `Bearer ${adminToken()}` },
    });
    expect(readTree.status).toBe(404); // this fixture has no saved tree; the route itself answered.
    expect(pages.getMainTree).toHaveBeenCalledWith(ORG);

    const routes = await app.request("/api/documents/routing/pages", {
      headers: { "x-org-id": ORG, Authorization: `Bearer ${adminToken()}` },
    });
    expect(routes.status).toBe(200);
    expect(pages.listRoutingPages).toHaveBeenCalledWith(ORG);
  });
});
