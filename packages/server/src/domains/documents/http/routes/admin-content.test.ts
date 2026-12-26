import { zitadelProjectRolesClaimKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentAdminSearchStore } from "../../../../kernel/documents/ports";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { orgMiddleware } from "../../../../platform/org";
import { installTestJwks, signTestToken } from "../../../auth/testing/test-tokens";
import { adminRow, memoryContentAdminStore } from "../../content-admin.test-helpers";
import { createAdminContentRoutes } from "./admin-content";

vi.mock("../../../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: vi.fn(() => "proj-123"),
}));

installTestJwks();

function editorToken(): string {
  return signTestToken({
    sub: "user-editor",
    [zitadelProjectRolesClaimKey("proj-123")]: { editor: { "org-1": "Tenant One" } },
  });
}

const testCodec = createCursorCodec({
  keys: [{ version: "test", secret: new Uint8Array(32).fill(9) }],
});

const FOLDER = "079fa3c8-5e77-4bd4-80dc-2a8f6a6af5d9";
const ID_A = "00000000-0000-4000-8000-000000000001";
const ID_B = "00000000-0000-4000-8000-000000000002";
const ID_C = "00000000-0000-4000-8000-000000000003";

function authHeaders(): Record<string, string> {
  return { "x-org-id": "org-1", Authorization: `Bearer ${editorToken()}` };
}

function testApp(store?: ContentAdminSearchStore) {
  const app = new Hono();
  app.use("*", orgMiddleware);
  app.route("/api/admin/content", createAdminContentRoutes({ store, cursorCodec: testCodec }));
  return app;
}

describe("GET /api/admin/content/entries", () => {
  beforeEach(() => {
    vi.stubEnv("ZITADEL_PROJECT_ID", "proj-123");
  });

  it("authenticates with content draft-write and scopes the store call to the request org", async () => {
    const { store, calls } = memoryContentAdminStore([adminRow({ id: ID_A })]);
    const app = testApp(store);
    const anonymous = await app.request("/api/admin/content/entries", {
      headers: { "x-org-id": "org-1" },
    });
    expect(anonymous.status).toBe(401);
    expect(calls).toHaveLength(0);

    const res = await app.request("/api/admin/content/entries", { headers: authHeaders() });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      orgId: "org-1",
      filters: {
        q: null,
        types: [],
        status: null,
        folderId: null,
        locale: null,
        sort: "updatedAt",
        direction: "desc",
      },
      page: { limit: 50, position: null },
    });
  });

  it("normalises repeated/comma types, parses filters, defaults and caps the limit", async () => {
    const { store, calls } = memoryContentAdminStore([
      adminRow({
        id: ID_A,
        type: "page",
        label: "Shoe care",
        status: "published",
        collectionId: FOLDER,
      }),
      adminRow({ id: ID_B, type: "product", label: "Shoe product", status: "published" }),
      adminRow({ id: ID_C, type: "page", label: "Shoe draft", status: "draft" }),
    ]);
    const app = testApp(store);
    const res = await app.request(
      `/api/admin/content/entries?q=shoe&type=page,product&type=product&status=published&folder=${FOLDER}&locale=fr-CA&sort=type&direction=asc&limit=250`,
      { headers: authHeaders() },
    );
    expect(res.status).toBe(200);
    expect(calls[0]?.filters).toMatchObject({
      q: "shoe",
      types: ["page", "product"],
      status: "published",
      folderId: FOLDER,
      locale: "fr-CA",
      sort: "type",
      direction: "asc",
    });
    expect(calls[0]?.page.limit).toBe(100);
    const body = await res.json();
    expect(body.data.items).toHaveLength(1);
    expect(body.data.items[0].id).toBe(ID_A);
    expect(Object.keys(body.data).sort()).toEqual(["items", "nextCursor"]);
    expect(Object.keys(body.data.items[0]).sort()).toEqual([
      "collectionId",
      "createdAt",
      "id",
      "label",
      "status",
      "type",
      "updatedAt",
    ]);
  });

  it("walks Next pages, permits a changed limit, and refuses a cursor for another query", async () => {
    const { store, calls } = memoryContentAdminStore([
      adminRow({ id: ID_A, label: "Shoe one", type: "page" }),
      adminRow({ id: ID_B, label: "Shoe two", type: "product" }),
      adminRow({ id: ID_C, label: "Shoe three", type: "page" }),
    ]);
    const app = testApp(store);
    const firstRes = await app.request("/api/admin/content/entries?q=shoe&limit=1", {
      headers: authHeaders(),
    });
    expect(firstRes.status).toBe(200);
    const first = (await firstRes.json()).data as {
      items: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(first.items.map((item) => item.id)).toEqual([ID_C]);
    expect(first.nextCursor).toEqual(expect.any(String));

    const nextRes = await app.request(
      `/api/admin/content/entries?q=shoe&limit=2&cursor=${encodeURIComponent(first.nextCursor as string)}`,
      { headers: authHeaders() },
    );
    expect(nextRes.status).toBe(200);
    const next = (await nextRes.json()).data as {
      items: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(next.items.map((item) => item.id)).toEqual([ID_B, ID_A]);
    expect(next.nextCursor).toBeNull();

    const wrongQ = await app.request(
      `/api/admin/content/entries?q=sneaker&cursor=${encodeURIComponent(first.nextCursor as string)}`,
      { headers: authHeaders() },
    );
    expect(wrongQ.status).toBe(400);
    expect(await wrongQ.json()).toMatchObject({
      code: "INVALID_CURSOR",
      details: { field: "cursor", reason: "wrong_query" },
    });

    const wrongSort = await app.request(
      `/api/admin/content/entries?q=shoe&sort=updatedAt&cursor=${encodeURIComponent(first.nextCursor as string)}`,
      { headers: authHeaders() },
    );
    expect(wrongSort.status).toBe(400);
    expect(await wrongSort.json()).toMatchObject({
      code: "INVALID_CURSOR",
      details: { reason: "wrong_query" },
    });
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it("answers named 400s for invalid limit, cursor, filters and legacy offset", async () => {
    const { store } = memoryContentAdminStore([adminRow({ id: ID_A })]);
    const app = testApp(store);
    for (const [query, code] of [
      ["limit=0", "INVALID_PAGE_LIMIT"],
      ["limit=abc", "INVALID_PAGE_LIMIT"],
      ["limit=1.5", "INVALID_PAGE_LIMIT"],
      ["cursor=garbage", "INVALID_CURSOR"],
      ["cursor=", "INVALID_CURSOR"],
    ] as const) {
      const res = await app.request(`/api/admin/content/entries?${query}`, {
        headers: authHeaders(),
      });
      expect(res.status, query).toBe(400);
      expect((await res.json()).code, query).toBe(code);
    }
    for (const query of [
      "offset=10",
      "sort=relevance",
      "status=deleted",
      "folder=not-a-uuid",
      "type=Page",
      "direction=up",
    ]) {
      const res = await app.request(`/api/admin/content/entries?${query}`, {
        headers: authHeaders(),
      });
      expect(res.status, query).toBe(400);
      expect((await res.json()).code, query).toBe("VALIDATION_ERROR");
    }
  });

  it("refuses a tampered cursor instead of falling back to page one", async () => {
    const { store, calls } = memoryContentAdminStore([
      adminRow({ id: ID_A, label: "Shoe one" }),
      adminRow({ id: ID_B, label: "Shoe two" }),
    ]);
    const app = testApp(store);
    const first = await app.request("/api/admin/content/entries?q=shoe&limit=1", {
      headers: authHeaders(),
    });
    const cursor = (await first.json()).data.nextCursor as string;
    const touched = cursor.slice(0, -1) + (cursor.endsWith("A") ? "B" : "A");
    const res = await app.request(
      `/api/admin/content/entries?q=shoe&cursor=${encodeURIComponent(touched)}`,
      { headers: authHeaders() },
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_CURSOR");
    // Only the first page reached the store.
    expect(calls).toHaveLength(1);
  });

  it("returns 503 when no search store is mounted instead of fabricating an empty page", async () => {
    const res = await testApp(undefined).request("/api/admin/content/entries", {
      headers: authHeaders(),
    });
    expect(res.status).toBe(503);
  });
});
