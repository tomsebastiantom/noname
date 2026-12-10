import { teamRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import { registerAuthTeamRoutes } from "./team";

/**
 * `GET /api/auth/:orgId/me/avatar` (H1): the account page's own avatar resource.
 *
 * This is what replaced the `avatarUrl`/`avatarVersion` pair on `/session`. It is self-only by URL shape, answers a
 * nullable pair (no avatar is a real answer), and must not require a staff role: a customer opening the account page
 * gets `null` and renders initials.
 */
const requireAuthenticatedUserMock = vi.fn();

vi.mock("../../../../kernel/auth/http/guards", async () => {
  const actual = await vi.importActual<typeof import("../../../../kernel/auth/http/guards")>(
    "../../../../kernel/auth/http/guards",
  );
  return { ...actual, requireAuthenticatedUser: (c: never) => requireAuthenticatedUserMock(c) };
});

function app(getAvatar: ReturnType<typeof vi.fn>) {
  const routes = new Hono();
  routes.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "internal" }, 500));
  routes.use("*", async (c, next) => {
    c.set("orgId", c.req.header("x-test-org") ?? "org-1");
    await next();
  });
  registerAuthTeamRoutes(routes, {
    identity: { getAvatar },
    tenantSettings: {
      resolveStoreSlug: async (slug: string) => (slug === "yogastore" ? "org-1" : null),
    },
    withOrgLock: async (_orgId, work) => work(),
  } as never);
  return routes;
}

beforeEach(() => {
  requireAuthenticatedUserMock.mockReset().mockResolvedValue({
    userId: "user-1",
    userToken: "token",
    payload: { sub: "user-1", email: "me@example.com" },
  });
});

describe("GET /:orgId/me/avatar — self avatar resource", () => {
  it("returns the stable URL and version for the caller's own avatar", async () => {
    const getAvatar = vi.fn(async () => ({
      key: "avatars/v1/org-1/user-1/v1",
      version: "v1",
    }));
    const routes = app(getAvatar);

    const response = await routes.request("/yogastore/me/avatar");
    const body = (await response.json()) as { data: unknown };

    expect(response.status).toBe(200);
    expect(body.data).toEqual({
      avatarUrl: "/api/auth/yogastore/users/user-1/avatar?v=v1",
      version: "v1",
    });
    expect(getAvatar).toHaveBeenCalledWith("org-1", "user-1");
    // No storage key or bucket URL ever crosses the wire.
    expect(JSON.stringify(body)).not.toContain("avatars/v1");
    expect(JSON.stringify(body)).not.toContain("http");
  });

  it("answers a nullable pair when the caller has no avatar (a customer, or no upload yet)", async () => {
    const routes = app(vi.fn(async () => null));

    const response = await routes.request("/yogastore/me/avatar");
    const body = (await response.json()) as { data: unknown };

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ avatarUrl: null, version: null });
    // The response is the declared contract, not an ad-hoc object.
    expect(teamRouteTable.getOwnAvatar.response.parse(body.data)).toEqual(body.data);
  });

  it("refuses an unauthenticated caller with 401 and reads no pointer", async () => {
    requireAuthenticatedUserMock.mockResolvedValueOnce(
      Response.json({ error: "Authentication required" }, { status: 401 }),
    );
    const getAvatar = vi.fn();
    const routes = app(getAvatar);

    expect((await routes.request("/yogastore/me/avatar")).status).toBe(401);
    expect(getAvatar).not.toHaveBeenCalled();
  });

  it("404s a caller acting for another org and reads no pointer", async () => {
    const getAvatar = vi.fn();
    const routes = app(getAvatar);

    const response = await routes.request("/yogastore/me/avatar", {
      headers: { "x-test-org": "org-2" },
    });

    expect(response.status).toBe(404);
    expect(getAvatar).not.toHaveBeenCalled();
  });

  it("404s an unknown store", async () => {
    expect((await app(vi.fn()).request("/unknown-store/me/avatar")).status).toBe(404);
  });
});
