import { zitadelProjectRolesClaimKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthorizationPort } from "../../../../kernel/auth/ports";
import type { DocumentService, DocumentStorage } from "../../../../kernel/documents/ports";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { orgMiddleware } from "../../../../platform/org";
import { installTestJwks, signTestToken } from "../../../auth/testing/test-tokens";
import type { AssetBinaryStorage } from "../../assets/binary";
import { ROUTE_LIST_CURSOR_KIND, routeListFingerprint } from "../../services/routes.service";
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
const ROUTE_ID = "11111111-1111-4111-8111-111111111111";
const PAGE_CONTENT_ID = "4f1a698b-da6a-4cc4-84eb-024fe80148b9";
const CURSOR_KEY = "a".repeat(64);
const ROUTE_UPDATED_MICROS = "1797000000000000";

const testCodec = createCursorCodec({ keys: [{ version: "k1", secret: CURSOR_KEY }] });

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
    listEntriesPage: vi.fn(async () => ({
      items: [documentRow(PAGE_CONTENT_ID, "page", { title: { "en-US": "Authored page" } })],
      nextCursor: "next-cursor",
    })),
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
    codec: () => testCodec,
    resolveUrl: vi.fn(async () => ({
      kind: "route",
      route: {
        routeId: ROUTE_ID,
        path: "/about",
        locale: "en-US",
        layoutRef: "home",
        contentRef: null,
      },
      locale: "en-US",
      path: "/about",
      canonicalUrl: "/about",
    })),
    listRoutes: vi.fn(async () => ({ items: [ROUTE], nextCursor: null })),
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
  app.onError((cause, c) => {
    if (cause instanceof DomainError) {
      return c.json(
        { error: cause.message, code: cause.code, details: cause.details },
        cause.httpStatus,
      );
    }
    return c.json({ error: "internal" }, 500);
  });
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

  it("lists one content type as a shared cursor page and rejects the retired offset shape", async () => {
    const { app, content } = testApp();
    const first = await app.request("/api/documents/page", { headers: authHeaders() });
    expect(first.status).toBe(200);
    expect(content.findByType).not.toHaveBeenCalled();
    expect(content.listEntriesPage).toHaveBeenLastCalledWith(ORG, "page", {
      limit: 50,
      cursor: null,
    });
    expect(await first.json()).toMatchObject({
      data: { nextCursor: "next-cursor", items: [{ id: PAGE_CONTENT_ID, type: "page" }] },
    });
    expect(first.headers.get("x-content-limit")).toBeNull();
    expect(first.headers.get("x-content-offset")).toBeNull();
    expect(first.headers.get("x-content-truncated")).toBeNull();

    const sized = await app.request("/api/documents/page?limit=25", { headers: authHeaders() });
    expect(sized.status).toBe(200);
    expect(content.listEntriesPage).toHaveBeenLastCalledWith(ORG, "page", {
      limit: 25,
      cursor: null,
    });

    const offset = await app.request("/api/documents/page?offset=10", { headers: authHeaders() });
    expect(offset.status).toBe(400);
    const invalidLimit = await app.request("/api/documents/page?limit=0", {
      headers: authHeaders(),
    });
    expect(invalidLimit.status).toBe(400);
    expect(content.listEntriesPage).toHaveBeenCalledTimes(2);
  });

  it("passes a paired exact data filter to the content list and refuses a half filter", async () => {
    const { app, content } = testApp();
    const filtered = await app.request(
      "/api/documents/editor_prefs?dataField=userId&dataValue=user-1&limit=1",
      { headers: authHeaders() },
    );
    expect(filtered.status).toBe(200);
    expect(content.listEntriesPage).toHaveBeenLastCalledWith(ORG, "editor_prefs", {
      limit: 1,
      cursor: null,
      filter: { field: "userId", value: "user-1" },
    });

    const half = await app.request("/api/documents/editor_prefs?dataField=userId", {
      headers: authHeaders(),
    });
    expect(half.status).toBe(400);

    const calls = content.listEntriesPage.mock.calls.length;
    const badField = await app.request(
      "/api/documents/editor_prefs?dataField=userId%20OR%201%3D1&dataValue=x",
      { headers: authHeaders() },
    );
    expect(badField.status).toBe(400);
    expect(content.listEntriesPage).toHaveBeenCalledTimes(calls);
  });

  it("lists, creates, reads, updates and deletes routes through `/routes`", async () => {
    const { app, routes } = testApp();

    const list = await app.request("/api/documents/routes", { headers: authHeaders() });
    expect(list.status).toBe(200);
    expect(routes.listRoutes).toHaveBeenCalledWith(
      ORG,
      { q: null, status: null, layoutRef: null, locale: null },
      { limit: 50, position: null },
    );
    const listed = (await list.json()) as {
      data: { items: Array<{ id: string; updatedAt: string }>; nextCursor: string | null };
    };
    expect(listed.data.items.map((row) => row.id)).toEqual([ROUTE_ID]);
    expect(listed.data.items[0]?.updatedAt).toBe(ROUTE.updatedAt);
    expect(listed.data.nextCursor).toBeNull();
    expect(listed.data).not.toHaveProperty("total");
    expect(listed.data).not.toHaveProperty("nextOffset");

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
    expect(routes.resolveUrl).toHaveBeenCalledWith(ORG, "/about/", {
      localeOverride: "en-US",
      redirects: false,
    });
    expect(routes.getRoute).not.toHaveBeenCalled();
    const payload = (await resolved.json()) as { data: { routeId: string; layoutRef: string } };
    expect(payload.data).toMatchObject({ routeId: ROUTE_ID, layoutRef: "home" });

    const missing = await app.request("/api/documents/routes/missing", { headers: authHeaders() });
    expect(missing.status).toBe(404);
    expect(routes.getRoute).toHaveBeenCalledWith(ORG, "missing");
  });

  it("parses route list filters and sends a validated cursor page request", async () => {
    const { app, routes } = testApp();
    const res = await app.request(
      "/api/documents/routes?q=about&status=published&layoutRef=home&locale=fr-FR&limit=1",
      { headers: authHeaders() },
    );
    expect(res.status).toBe(200);
    expect(routes.listRoutes).toHaveBeenCalledWith(
      ORG,
      { q: "about", status: "published", layoutRef: "home", locale: "fr-FR" },
      { limit: 1, position: null },
    );
  });

  it("caps oversized limits and rejects non-positive/non-integer limits with named 400s", async () => {
    const { app, routes } = testApp();
    const capped = await app.request("/api/documents/routes?limit=999", {
      headers: authHeaders(),
    });
    expect(capped.status).toBe(200);
    expect(routes.listRoutes).toHaveBeenLastCalledWith(
      ORG,
      { q: null, status: null, layoutRef: null, locale: null },
      { limit: 200, position: null },
    );

    for (const limit of ["0", "-1", "1.5", "abc"]) {
      const bad = await app.request(`/api/documents/routes?limit=${encodeURIComponent(limit)}`, {
        headers: authHeaders(),
      });
      expect(bad.status).toBe(400);
      expect((await bad.json()) as { code: string }).toMatchObject({ code: "INVALID_PAGE_LIMIT" });
    }
  });

  it("rejects malformed, tampered, wrong-filter and wrong-shape cursors instead of restarting page one", async () => {
    const { app, routes } = testApp();
    const filter = {
      q: null,
      status: "published" as const,
      layoutRef: null,
      locale: null,
    };
    const cursor = testCodec.encode({
      kind: ROUTE_LIST_CURSOR_KIND,
      fingerprint: routeListFingerprint(filter),
      position: [ROUTE_UPDATED_MICROS, ROUTE_ID] as const,
    });
    routes.listRoutes.mockResolvedValueOnce({ items: [ROUTE], nextCursor: cursor } as never);

    const first = await app.request("/api/documents/routes?status=published", {
      headers: authHeaders(),
    });
    expect(first.status).toBe(200);
    const nextCursor = ((await first.json()) as { data: { nextCursor: string } }).data.nextCursor;
    expect(nextCursor).toBe(cursor);

    const continued = await app.request(
      `/api/documents/routes?status=published&cursor=${encodeURIComponent(cursor)}`,
      { headers: authHeaders() },
    );
    expect(continued.status).toBe(200);
    expect(routes.listRoutes).toHaveBeenLastCalledWith(ORG, filter, {
      limit: 50,
      position: [ROUTE_UPDATED_MICROS, ROUTE_ID],
    });

    // Keep the token's shape/length but flip one ciphertext character: the authenticated
    // decryption must reject it as tampered rather than mistaking it for malformed.
    const tampered = `${cursor.slice(0, -1)}${cursor.endsWith("A") ? "B" : "A"}`;
    for (const [query, expectedReason] of [
      ["cursor=garbage", "malformed"],
      [`status=published&cursor=${encodeURIComponent(tampered)}`, "tampered"],
      [`status=draft&cursor=${encodeURIComponent(cursor)}`, "wrong_query"],
      [`q=about&status=published&cursor=${encodeURIComponent(cursor)}`, "wrong_query"],
    ] as const) {
      const bad = await app.request(`/api/documents/routes?${query}`, {
        headers: authHeaders(),
      });
      expect(bad.status).toBe(400);
      expect(await bad.json()).toMatchObject({
        code: "INVALID_CURSOR",
        details: { reason: expectedReason },
      });
    }

    const wrongShape = testCodec.encode({
      kind: ROUTE_LIST_CURSOR_KIND,
      fingerprint: routeListFingerprint(filter),
      position: ["not-micros", ROUTE_ID] as const,
    });
    const badShape = await app.request(
      `/api/documents/routes?status=published&cursor=${encodeURIComponent(wrongShape)}`,
      { headers: authHeaders() },
    );
    expect(badShape.status).toBe(400);
    expect(await badShape.json()).toMatchObject({
      code: "INVALID_CURSOR",
      details: { reason: "malformed" },
    });
  });
});
