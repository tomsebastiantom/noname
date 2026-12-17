import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { ORG_ID_KEY } from "../../../../platform/org";
import {
  AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
  AUTH_TEAM_USERS_CURSOR_KIND,
  authScopeCatalogFingerprint,
  authTeamUsersFingerprint,
} from "../../pagination";
import { registerAuthTeamRoutes } from "./team";

const hoisted = vi.hoisted(() => ({ guard: vi.fn() }));

vi.mock("./deps", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./deps")>();
  return { ...actual, requireScopeOrAuthManage: hoisted.guard };
});

const TEST_CODEC = createCursorCodec({ keys: [{ version: "test", secret: "79".repeat(32) }] });

const TEAM_USER = {
  userId: "user-1",
  email: "user@example.com",
  displayName: "User One",
  state: "USER_STATE_ACTIVE",
  role: "editor" as const,
  mfaEnrolled: false,
};

function buildApp() {
  const listTeamUsersPage = vi.fn(async () => ({ items: [TEAM_USER], nextCursor: null }));
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerAuthTeamRoutes(app, {
    identity: { listTeamUsersPage } as never,
    withOrgLock: (async (_orgId, work) => work({ avatarPointers: {} as never })) as never,
    cursorCodec: TEST_CODEC,
  });
  app.onError((err, c) => {
    if (err instanceof DomainError) {
      return c.json({ error: err.message, code: err.code, details: err.details }, err.httpStatus);
    }
    throw err;
  });
  return { app, listTeamUsersPage };
}

beforeEach(() => {
  hoisted.guard.mockReset();
  hoisted.guard.mockResolvedValue({ userId: "admin-1", userToken: "t", permissions: [] });
});

describe("GET /:orgId/users standard page", () => {
  it("returns only items/nextCursor and uses the default limit for the first page", async () => {
    const { app, listTeamUsersPage } = buildApp();
    const res = await app.request("/org-1/users");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(Object.keys(body.data).sort()).toEqual(["items", "nextCursor"]);
    expect(body.data).toEqual({ items: [TEAM_USER], nextCursor: null });
    expect(listTeamUsersPage).toHaveBeenCalledWith("org-1", { limit: 50, position: null });
  });

  it("caps an oversized limit at 200", async () => {
    const { app, listTeamUsersPage } = buildApp();
    const res = await app.request("/org-1/users?limit=500");
    expect(res.status).toBe(200);
    expect(listTeamUsersPage).toHaveBeenCalledWith("org-1", { limit: 200, position: null });
  });

  it.each(["0", "-1", "2.5", "abc"])("rejects invalid limit %j", async (limit) => {
    const { app, listTeamUsersPage } = buildApp();
    const res = await app.request(`/org-1/users?limit=${encodeURIComponent(limit)}`);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("INVALID_PAGE_LIMIT");
    expect(listTeamUsersPage).not.toHaveBeenCalled();
  });

  it("refuses offset and other unknown query parameters", async () => {
    for (const query of ["offset=25", "page=2", "limit=10&offset=5", "foo=1"]) {
      const { app, listTeamUsersPage } = buildApp();
      const res = await app.request(`/org-1/users?${query}`);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe("BAD_REQUEST");
      expect(listTeamUsersPage).not.toHaveBeenCalled();
    }
  });

  it("passes the decoded keyset position and keeps the cursor bound to kind and query", async () => {
    const { app, listTeamUsersPage } = buildApp();
    const cursor = TEST_CODEC.encode({
      kind: AUTH_TEAM_USERS_CURSOR_KIND,
      fingerprint: authTeamUsersFingerprint(),
      position: ["user-9"],
    });
    const res = await app.request(`/org-1/users?limit=25&cursor=${encodeURIComponent(cursor)}`);
    expect(res.status).toBe(200);
    expect(listTeamUsersPage).toHaveBeenCalledWith("org-1", {
      limit: 25,
      position: ["user-9"],
    });

    const wrongKind = TEST_CODEC.encode({
      kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
      fingerprint: authScopeCatalogFingerprint("collections"),
      position: ["user-9"],
    });
    const wrongKindRes = await app.request(`/org-1/users?cursor=${encodeURIComponent(wrongKind)}`);
    expect(wrongKindRes.status).toBe(400);
    expect(
      ((await wrongKindRes.json()) as { code: string; details?: { reason?: string } }).details
        ?.reason,
    ).toBe("wrong_kind");

    const wrongQuery = TEST_CODEC.encode({
      kind: AUTH_TEAM_USERS_CURSOR_KIND,
      fingerprint: authScopeCatalogFingerprint("collections"),
      position: ["user-9"],
    });
    const wrongQueryRes = await app.request(
      `/org-1/users?cursor=${encodeURIComponent(wrongQuery)}`,
    );
    expect(wrongQueryRes.status).toBe(400);
    expect(
      ((await wrongQueryRes.json()) as { code: string; details?: { reason?: string } }).details
        ?.reason,
    ).toBe("wrong_query");
  });

  it("rejects a malformed cursor position instead of returning a page", async () => {
    const { app, listTeamUsersPage } = buildApp();
    const cursor = TEST_CODEC.encode({
      kind: AUTH_TEAM_USERS_CURSOR_KIND,
      fingerprint: authTeamUsersFingerprint(),
      position: ["user-9", "extra"],
    });
    const res = await app.request(`/org-1/users?cursor=${encodeURIComponent(cursor)}`);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("INVALID_CURSOR");
    expect(listTeamUsersPage).not.toHaveBeenCalled();
  });

  it("round-trips a mixed-case roster search cursor and refuses another search", async () => {
    const { app, listTeamUsersPage } = buildApp();
    const firstPageCursor = TEST_CODEC.encode({
      kind: AUTH_TEAM_USERS_CURSOR_KIND,
      fingerprint: authTeamUsersFingerprint("marketing"),
      position: ["user-1"],
    });
    listTeamUsersPage.mockResolvedValueOnce({ items: [TEAM_USER], nextCursor: firstPageCursor });

    const first = await app.request(
      `/org-1/users?q=${encodeURIComponent("  Marketing  ")}&limit=2`,
    );
    expect(first.status).toBe(200);
    expect(listTeamUsersPage).toHaveBeenLastCalledWith("org-1", {
      limit: 2,
      position: null,
      q: "marketing",
    });

    const second = await app.request(
      `/org-1/users?q=Marketing&limit=2&cursor=${encodeURIComponent(firstPageCursor)}`,
    );
    expect(second.status).toBe(200);
    expect(listTeamUsersPage).toHaveBeenLastCalledWith("org-1", {
      limit: 2,
      position: ["user-1"],
      q: "marketing",
    });

    const wrongSearch = await app.request(
      `/org-1/users?q=finance&limit=2&cursor=${encodeURIComponent(firstPageCursor)}`,
    );
    expect(wrongSearch.status).toBe(400);
    const wrongSearchBody = (await wrongSearch.json()) as {
      code: string;
      details?: { reason?: string };
    };
    expect(wrongSearchBody.code).toBe("INVALID_CURSOR");
    expect(wrongSearchBody.details?.reason).toBe("wrong_query");
  });

  it("rejects an overlong roster search before reading a page", async () => {
    const { app, listTeamUsersPage } = buildApp();
    const res = await app.request(`/org-1/users?q=${encodeURIComponent("x".repeat(201))}`);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("BAD_REQUEST");
    expect(listTeamUsersPage).not.toHaveBeenCalled();
  });

  it("keeps the cross-tenant refusal ahead of the permission check", async () => {
    const { app, listTeamUsersPage } = buildApp();
    const res = await app.request("/org-2/users?offset=1");
    expect(res.status).toBe(404);
    expect(hoisted.guard).not.toHaveBeenCalled();
    expect(listTeamUsersPage).not.toHaveBeenCalled();
  });

  it("keeps the permission refusal ahead of pagination", async () => {
    const { app, listTeamUsersPage } = buildApp();
    hoisted.guard.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Forbidden", code: "FORBIDDEN" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    );
    const res = await app.request("/org-1/users?offset=1");
    expect(res.status).toBe(403);
    expect(listTeamUsersPage).not.toHaveBeenCalled();
  });
});
