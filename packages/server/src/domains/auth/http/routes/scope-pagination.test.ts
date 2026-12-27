import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec, pageCursorFingerprint } from "../../../../kernel/http/pagination";
import { ORG_ID_KEY } from "../../../../platform/org";
import {
  AUTH_DOCUMENT_EDITORS_CURSOR_KIND,
  AUTH_DOCUMENT_PUBLISHERS_CURSOR_KIND,
  AUTH_SCOPE_AGENT_BINDINGS_CURSOR_KIND,
  AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
  AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND,
  AUTH_SCOPE_TEAMS_CURSOR_KIND,
  AUTH_TEAM_MEMBERS_CURSOR_KIND,
  AUTH_USER_ACCESS_CURSOR_KIND,
  authDocumentMembersFingerprint,
  authScopeBindingsFingerprint,
  authScopeCatalogFingerprint,
  authTeamMembersFingerprint,
  authUserAccessFingerprint,
} from "../../pagination";
import { registerAuthScopeRoutes } from "./scope";

const hoisted = vi.hoisted(() => ({ guard: vi.fn() }));

vi.mock("./deps", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./deps")>();
  return { ...actual, requireScopeOrAuthManage: hoisted.guard };
});

const TEST_CODEC = createCursorCodec({ keys: [{ version: "test", secret: "77".repeat(32) }] });

const PAGE_METHODS = [
  "listCollectionsPage",
  "listTeamsPage",
  "listCollectionTeamBindingsPage",
  "listCollectionAgentBindingsPage",
  "listTeamMembersPage",
  "listUserAccessPage",
  "listDocumentEditorsPage",
  "listDocumentPublishersPage",
] as const;

function buildApp() {
  const authorization = Object.fromEntries(
    PAGE_METHODS.map((method) => [method, vi.fn(async () => ({ items: [], nextCursor: null }))]),
  ) as Record<(typeof PAGE_METHODS)[number], ReturnType<typeof vi.fn>>;
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerAuthScopeRoutes(app, {
    authorization: authorization as never,
    cursorCodec: TEST_CODEC,
  });
  app.onError((err, c) => {
    if (err instanceof DomainError) {
      return c.json({ error: err.message, code: err.code, details: err.details }, err.httpStatus);
    }
    throw err;
  });
  return { app, authorization };
}

beforeEach(() => {
  hoisted.guard.mockReset();
  hoisted.guard.mockResolvedValue({ userId: "admin-1", userToken: "t", permissions: [] });
});

describe("auth scope cursor pages at the HTTP boundary", () => {
  it("uses the default limit and passes no position for the first page", async () => {
    const { app, authorization } = buildApp();
    const res = await app.request("/org-1/scope/collections");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(Object.keys(body.data).sort()).toEqual(["items", "nextCursor"]);
    expect(body.data).toEqual({ items: [], nextCursor: null });
    expect(authorization.listCollectionsPage).toHaveBeenCalledWith("org-1", {
      limit: 50,
      position: null,
    });
  });

  it("caps a valid oversized limit at the shared hard maximum", async () => {
    const { app, authorization } = buildApp();
    const res = await app.request("/org-1/scope/teams?limit=900");
    expect(res.status).toBe(200);
    expect(authorization.listTeamsPage).toHaveBeenCalledWith("org-1", {
      limit: 200,
      position: null,
    });
  });

  it.each(["0", "-1", "1.5", "abc", ""])(
    "rejects invalid limit %j as INVALID_PAGE_LIMIT",
    async (limit) => {
      const { app, authorization } = buildApp();
      const res = await app.request(`/org-1/scope/collections?limit=${encodeURIComponent(limit)}`);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code: string; details?: { field?: string } };
      expect(body.code).toBe("INVALID_PAGE_LIMIT");
      expect(body.details?.field).toBe("limit");
      expect(authorization.listCollectionsPage).not.toHaveBeenCalled();
    },
  );

  it.each(["offset=1", "page=2", "limit=10&offset=0"])(
    "refuses legacy/unknown page query %s instead of ignoring it",
    async (query) => {
      const { app, authorization } = buildApp();
      const res = await app.request(`/org-1/scope/collections?${query}`);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe("BAD_REQUEST");
      expect(authorization.listCollectionsPage).not.toHaveBeenCalled();
    },
  );

  it.each(PAGE_METHODS)("decodes a cursor with the kind and fingerprint of %s", async (method) => {
    const cases: Array<{
      path: string;
      method: (typeof PAGE_METHODS)[number];
      kind: string;
      fingerprint: string;
      position: string[];
    }> = [
      {
        path: "/org-1/scope/collections",
        method: "listCollectionsPage",
        kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
        fingerprint: authScopeCatalogFingerprint("collections"),
        position: ["alpha", "id-1"],
      },
      {
        path: "/org-1/scope/teams",
        method: "listTeamsPage",
        kind: AUTH_SCOPE_TEAMS_CURSOR_KIND,
        fingerprint: authScopeCatalogFingerprint("teams"),
        position: ["alpha"],
      },
      {
        path: "/org-1/scope/bindings",
        method: "listCollectionTeamBindingsPage",
        kind: AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND,
        fingerprint: authScopeBindingsFingerprint("team"),
        position: ["alpha", "team-a"],
      },
      {
        path: "/org-1/scope/agent-bindings",
        method: "listCollectionAgentBindingsPage",
        kind: AUTH_SCOPE_AGENT_BINDINGS_CURSOR_KIND,
        fingerprint: authScopeBindingsFingerprint("agent"),
        position: ["alpha", "agent-a"],
      },
      {
        path: "/org-1/scope/team/alpha/members",
        method: "listTeamMembersPage",
        kind: AUTH_TEAM_MEMBERS_CURSOR_KIND,
        fingerprint: authTeamMembersFingerprint("alpha"),
        position: ["user-1"],
      },
      {
        path: "/org-1/scope/team/users/user-1/access",
        method: "listUserAccessPage",
        kind: AUTH_USER_ACCESS_CURSOR_KIND,
        fingerprint: authUserAccessFingerprint("user-1"),
        position: ["0", "alpha"],
      },
      {
        path: "/org-1/scope/document/doc-1/editors",
        method: "listDocumentEditorsPage",
        kind: AUTH_DOCUMENT_EDITORS_CURSOR_KIND,
        fingerprint: authDocumentMembersFingerprint("editors", "doc-1"),
        position: ["user-1"],
      },
      {
        path: "/org-1/scope/document/doc-1/publishers",
        method: "listDocumentPublishersPage",
        kind: AUTH_DOCUMENT_PUBLISHERS_CURSOR_KIND,
        fingerprint: authDocumentMembersFingerprint("publishers", "doc-1"),
        position: ["user-1"],
      },
    ];
    const testCase = cases.find((entry) => entry.method === method);
    if (!testCase) throw new Error(`missing case for ${method}`);
    const cursor = TEST_CODEC.encode({
      kind: testCase.kind,
      fingerprint: testCase.fingerprint,
      position: testCase.position,
    });
    const { app, authorization } = buildApp();
    const res = await app.request(`${testCase.path}?limit=7&cursor=${encodeURIComponent(cursor)}`);
    expect(res.status).toBe(200);
    expect(authorization[method]).toHaveBeenCalledWith(
      "org-1",
      ...(testCase.method === "listTeamMembersPage"
        ? ["alpha", { limit: 7, position: testCase.position }]
        : testCase.method === "listUserAccessPage"
          ? ["user-1", { limit: 7, position: testCase.position }]
          : testCase.method === "listDocumentEditorsPage" ||
              testCase.method === "listDocumentPublishersPage"
            ? ["doc-1", { limit: 7, position: testCase.position }]
            : [{ limit: 7, position: testCase.position }]),
    );
  });

  it("returns INVALID_CURSOR for another collection's token and for a changed query", async () => {
    const { app } = buildApp();
    const wrongKind = TEST_CODEC.encode({
      kind: AUTH_SCOPE_TEAMS_CURSOR_KIND,
      fingerprint: authScopeCatalogFingerprint("teams"),
      position: ["alpha"],
    });
    const first = await app.request(
      `/org-1/scope/collections?cursor=${encodeURIComponent(wrongKind)}`,
    );
    expect(first.status).toBe(400);
    const firstBody = (await first.json()) as { code: string; details?: { reason?: string } };
    expect(firstBody.code).toBe("INVALID_CURSOR");
    expect(firstBody.details?.reason).toBe("wrong_kind");

    const wrongQuery = TEST_CODEC.encode({
      kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
      fingerprint: authScopeCatalogFingerprint("teams"),
      position: ["alpha", "id-1"],
    });
    const second = await app.request(
      `/org-1/scope/collections?cursor=${encodeURIComponent(wrongQuery)}`,
    );
    expect(second.status).toBe(400);
    const secondBody = (await second.json()) as { code: string; details?: { reason?: string } };
    expect(secondBody.code).toBe("INVALID_CURSOR");
    expect(secondBody.details?.reason).toBe("wrong_query");
  });

  it("rejects a tampered cursor without falling back to page one", async () => {
    const { app, authorization } = buildApp();
    const cursor = TEST_CODEC.encode({
      kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
      fingerprint: authScopeCatalogFingerprint("collections"),
      position: ["alpha", "id-1"],
    });
    const [prefix, version, body] = cursor.split(".");
    const tampered = `${prefix}.${version}.${body.slice(0, -2)}${body.endsWith("AA") ? "BB" : "AA"}`;
    const res = await app.request(
      `/org-1/scope/collections?cursor=${encodeURIComponent(tampered)}`,
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("INVALID_CURSOR");
    expect(authorization.listCollectionsPage).not.toHaveBeenCalled();
  });

  it("refuses a malformed position tuple at the route boundary", async () => {
    const { app, authorization } = buildApp();
    const cursor = TEST_CODEC.encode({
      kind: AUTH_USER_ACCESS_CURSOR_KIND,
      fingerprint: authUserAccessFingerprint("user-1"),
      position: ["team", "alpha"],
    });
    const res = await app.request(
      `/org-1/scope/team/users/user-1/access?cursor=${encodeURIComponent(cursor)}`,
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("INVALID_CURSOR");
    expect(authorization.listUserAccessPage).not.toHaveBeenCalled();
  });

  it("accepts a document position tuple for the user's access summary", async () => {
    const { app, authorization } = buildApp();
    const position = ["2", "welcome", "doc-1"];
    const cursor = TEST_CODEC.encode({
      kind: AUTH_USER_ACCESS_CURSOR_KIND,
      fingerprint: authUserAccessFingerprint("user-1"),
      position,
    });
    const res = await app.request(
      `/org-1/scope/team/users/user-1/access?limit=7&cursor=${encodeURIComponent(cursor)}`,
    );
    expect(res.status).toBe(200);
    expect(authorization.listUserAccessPage).toHaveBeenCalledWith("org-1", "user-1", {
      limit: 7,
      position,
    });
  });

  it.each(["0", "1"])("refuses a three-part position for non-document rank %s", async (rank) => {
    const { app, authorization } = buildApp();
    const cursor = TEST_CODEC.encode({
      kind: AUTH_USER_ACCESS_CURSOR_KIND,
      fingerprint: authUserAccessFingerprint("user-1"),
      position: [rank, "alpha", "doc-1"],
    });
    const res = await app.request(
      `/org-1/scope/team/users/user-1/access?cursor=${encodeURIComponent(cursor)}`,
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("INVALID_CURSOR");
    expect(authorization.listUserAccessPage).not.toHaveBeenCalled();
  });

  it("refuses a two-part document position", async () => {
    const { app, authorization } = buildApp();
    const cursor = TEST_CODEC.encode({
      kind: AUTH_USER_ACCESS_CURSOR_KIND,
      fingerprint: authUserAccessFingerprint("user-1"),
      position: ["2", "welcome"],
    });
    const res = await app.request(
      `/org-1/scope/team/users/user-1/access?cursor=${encodeURIComponent(cursor)}`,
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("INVALID_CURSOR");
    expect(authorization.listUserAccessPage).not.toHaveBeenCalled();
  });

  it("refuses a cross-tenant request before checking permission or pagination", async () => {
    const { app, authorization } = buildApp();
    const res = await app.request("/org-2/scope/collections?offset=1");
    expect(res.status).toBe(404);
    expect(hoisted.guard).not.toHaveBeenCalled();
    expect(authorization.listCollectionsPage).not.toHaveBeenCalled();
  });

  it("keeps the permission check ahead of pagination and returns its refusal", async () => {
    const { app, authorization } = buildApp();
    hoisted.guard.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Forbidden", code: "FORBIDDEN" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    );
    const res = await app.request("/org-1/scope/collections?offset=1");
    expect(res.status).toBe(403);
    expect(authorization.listCollectionsPage).not.toHaveBeenCalled();
  });

  it("forwards a bounded collection search and binds it to the cursor fingerprint", async () => {
    const { app, authorization } = buildApp();
    const first = await app.request("/org-1/scope/collections?q=marketing&limit=5");
    expect(first.status).toBe(200);
    expect(authorization.listCollectionsPage).toHaveBeenCalledWith("org-1", {
      limit: 5,
      position: null,
      q: "marketing",
    });

    const cursor = TEST_CODEC.encode({
      kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
      fingerprint: authScopeCatalogFingerprint("collections", "marketing"),
      position: ["alpha", "id-1"],
    });
    const second = await app.request(
      `/org-1/scope/collections?q=marketing&cursor=${encodeURIComponent(cursor)}`,
    );
    expect(second.status).toBe(200);
    expect(authorization.listCollectionsPage).toHaveBeenLastCalledWith("org-1", {
      limit: 50,
      position: ["alpha", "id-1"],
      q: "marketing",
    });

    const wrongQuery = await app.request(
      `/org-1/scope/collections?cursor=${encodeURIComponent(cursor)}`,
    );
    expect(wrongQuery.status).toBe(400);
    expect(((await wrongQuery.json()) as { details?: { reason?: string } }).details?.reason).toBe(
      "wrong_query",
    );
  });

  it("round-trips the first page's mixed-case collection search cursor and refuses another search", async () => {
    const { app, authorization } = buildApp();
    const firstPageCursor = TEST_CODEC.encode({
      kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
      fingerprint: authScopeCatalogFingerprint("collections", "marketing"),
      position: ["alpha", "id-1"],
    });
    authorization.listCollectionsPage.mockResolvedValueOnce({
      items: [],
      nextCursor: firstPageCursor,
    });

    const first = await app.request(
      `/org-1/scope/collections?q=${encodeURIComponent("  Marketing  ")}&limit=5`,
    );
    expect(first.status).toBe(200);
    expect(authorization.listCollectionsPage).toHaveBeenLastCalledWith("org-1", {
      limit: 5,
      position: null,
      q: "marketing",
    });

    const second = await app.request(
      `/org-1/scope/collections?q=Marketing&limit=5&cursor=${encodeURIComponent(firstPageCursor)}`,
    );
    expect(second.status).toBe(200);
    expect(authorization.listCollectionsPage).toHaveBeenLastCalledWith("org-1", {
      limit: 5,
      position: ["alpha", "id-1"],
      q: "marketing",
    });

    const wrongSearch = await app.request(
      `/org-1/scope/collections?q=marketing-ops&limit=5&cursor=${encodeURIComponent(firstPageCursor)}`,
    );
    expect(wrongSearch.status).toBe(400);
    const wrongSearchBody = (await wrongSearch.json()) as {
      code: string;
      details?: { reason?: string };
    };
    expect(wrongSearchBody.code).toBe("INVALID_CURSOR");
    expect(wrongSearchBody.details?.reason).toBe("wrong_query");
  });

  it("rejects an overlong collection search before reading a page", async () => {
    const { app, authorization } = buildApp();
    const res = await app.request(
      `/org-1/scope/collections?q=${encodeURIComponent("x".repeat(201))}`,
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("BAD_REQUEST");
    expect(authorization.listCollectionsPage).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "teams",
      path: "/org-1/scope/teams",
      method: "listTeamsPage",
      kind: AUTH_SCOPE_TEAMS_CURSOR_KIND,
      filters: {},
      sort: "slug:asc",
      position: ["alpha"],
    },
    {
      name: "collections",
      path: "/org-1/scope/collections",
      method: "listCollectionsPage",
      kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
      filters: {},
      sort: "slug:asc,id:asc",
      position: ["alpha", "id-1"],
    },
    {
      name: "team bindings",
      path: "/org-1/scope/bindings",
      method: "listCollectionTeamBindingsPage",
      kind: AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND,
      filters: {},
      sort: "collection:asc,team:asc",
      position: ["alpha", "team-a"],
    },
    {
      name: "agent bindings",
      path: "/org-1/scope/agent-bindings",
      method: "listCollectionAgentBindingsPage",
      kind: AUTH_SCOPE_AGENT_BINDINGS_CURSOR_KIND,
      filters: {},
      sort: "collection:asc,agent:asc",
      position: ["alpha", "agent-a"],
    },
    {
      name: "user access summary",
      path: "/org-1/scope/team/users/user-1/access",
      method: "listUserAccessPage",
      kind: AUTH_USER_ACCESS_CURSOR_KIND,
      filters: { userId: "user-1" },
      sort: "kind-rank:asc,slug:asc,id:asc",
      position: ["0", "alpha"],
    },
  ])(
    "refuses a pre-change $name cursor as wrong_query instead of replaying it",
    async (testCase) => {
      const { app, authorization } = buildApp();
      const oldFingerprint = pageCursorFingerprint({
        filters: testCase.filters,
        sort: testCase.sort,
      });
      const cursor = TEST_CODEC.encode({
        kind: testCase.kind,
        fingerprint: oldFingerprint,
        position: testCase.position,
      });
      const res = await app.request(
        `${testCase.path}?limit=7&cursor=${encodeURIComponent(cursor)}`,
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code: string; details?: { reason?: string } };
      expect(body.code).toBe("INVALID_CURSOR");
      expect(body.details?.reason).toBe("wrong_query");
      expect(authorization[testCase.method]).not.toHaveBeenCalled();
    },
  );
});
