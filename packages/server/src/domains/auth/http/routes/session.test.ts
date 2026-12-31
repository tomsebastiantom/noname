import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import { registerAuthSessionRoutes, sessionIdentityFallback } from "./session";

/**
 * `/session` identity (L57, spec §5.3): the server answers *who the caller is* from the IdP, beside the authority
 * projection it already returned.
 *
 * The security property the test exists for: identity is never taken from the request. A query parameter or header
 * named `email` must not change the answer — only the verified token payload is a fallback source.
 */
const requireAuthenticatedUserMock = vi.fn();

vi.mock("../../../../kernel/auth/http/guards", async () => {
  const actual = await vi.importActual<typeof import("../../../../kernel/auth/http/guards")>(
    "../../../../kernel/auth/http/guards",
  );
  return { ...actual, requireAuthenticatedUser: (c: never) => requireAuthenticatedUserMock(c) };
});

const TENANT_SETTINGS = {
  resolveStoreSlug: async (slug: string) => (slug === "yogastore" ? "org-1" : null),
};

function app(
  options: {
    status?: Record<string, unknown>;
    authority?: Record<string, unknown>;
    payload?: Record<string, unknown>;
  } = {},
) {
  const getSessionStatus = vi.fn(
    async (
      _orgId: string,
      _userId: string,
      _fallback?: { email: string | null; displayName: string | null },
    ) => ({
      userId: "user-1",
      requireMfaForAdmin: false,
      mfaEnrolled: true,
      email: "zoe@example.com",
      displayName: "Zoe Z",
      avatarVisibility: "team",
      ...options.status,
    }),
  );
  const projectSessionAuthority = vi.fn(async () => ({
    roles: ["admin"],
    permissions: ["auth:manage"],
    teamRole: "admin",
    ...options.authority,
  }));

  const routes = new Hono();
  routes.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "internal" }, 500));
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  registerAuthSessionRoutes(routes, {
    identity: { getSessionStatus },
    authorization: { projectSessionAuthority },
    tenantSettings: TENANT_SETTINGS,
  } as never);

  return { routes, getSessionStatus, projectSessionAuthority };
}

beforeEach(() => {
  requireAuthenticatedUserMock.mockReset().mockResolvedValue({
    userId: "user-1",
    userToken: "token",
    payload: {
      sub: "user-1",
      email: "claim@example.com",
      name: "Claim Name",
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
  });
});

describe("GET /:orgId/session identity", () => {
  it("returns the resolved identity beside the authority projection", async () => {
    const { routes, projectSessionAuthority } = app();

    const response = await routes.request("/yogastore/session");
    const body = (await response.json()) as { data: Record<string, unknown> };

    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({
      userId: "user-1",
      email: "zoe@example.com",
      displayName: "Zoe Z",
      avatarVisibility: "team",
      roles: ["admin"],
      permissions: ["auth:manage"],
      teamRole: "admin",
    });
    // H1: media is its own resource; the session no longer carries it, so no avatar read can fail a session.
    expect(body.data).not.toHaveProperty("avatarUrl");
    expect(body.data).not.toHaveProperty("avatarVersion");
    // The session route resolves the tenant org; the authority projection filters grants to it (D-005).
    expect(projectSessionAuthority).toHaveBeenCalledWith(
      expect.objectContaining({ userToken: "token", orgId: "org-1" }),
    );
  });

  it("drops a stray avatar version from the identity answer (H1)", async () => {
    const { routes } = app({ status: { avatarVersion: "v1" } });

    const response = await routes.request("/yogastore/session");
    const body = (await response.json()) as { data: Record<string, unknown> };

    expect(response.status).toBe(200);
    // The response contract no longer has a place for it, and no stable avatar URL is composed here.
    expect(body.data).not.toHaveProperty("avatarVersion");
    expect(body.data).not.toHaveProperty("avatarUrl");
  });

  it("carries the tenant avatar policy so the account page can word its hint", async () => {
    const { routes } = app({ status: { avatarVisibility: "public" } });

    const response = await routes.request("/yogastore/session");
    const body = (await response.json()) as { data: Record<string, unknown> };

    expect(response.status).toBe(200);
    expect(body.data.avatarVisibility).toBe("public");
  });

  it("passes the verified token claims as the fallback, never the request", async () => {
    const { routes, getSessionStatus } = app();

    await routes.request(
      "/yogastore/session?email=evil@example.com&displayName=Evil&avatarUrl=https://evil.example/x.png",
      { headers: { "x-user-email": "evil@example.com", "x-user-name": "Evil" } },
    );

    expect(getSessionStatus).toHaveBeenCalledWith("org-1", "user-1", {
      email: "claim@example.com",
      displayName: "Claim Name",
    });
  });

  it("keeps a null identity a 200 answer, not a denial", async () => {
    const { routes } = app({ status: { email: null, displayName: null } });

    const response = await routes.request("/yogastore/session");
    const body = (await response.json()) as { data: Record<string, unknown> };

    expect(response.status).toBe(200);
    expect(body.data.email).toBeNull();
    expect(body.data.displayName).toBeNull();
  });

  it("returns 404 for an unknown store", async () => {
    const { routes } = app();

    const response = await routes.request("/other-store/session");

    expect(response.status).toBe(404);
  });

  it("does not answer with authority when the caller is not authenticated", async () => {
    requireAuthenticatedUserMock.mockResolvedValueOnce(new Response("no", { status: 401 }));
    const { routes, getSessionStatus } = app();

    const response = await routes.request("/yogastore/session");

    expect(response.status).toBe(401);
    expect(getSessionStatus).not.toHaveBeenCalled();
  });
});

describe("sessionIdentityFallback", () => {
  it("reads email and name", () => {
    expect(sessionIdentityFallback({ email: "a@b.co", name: "Ada B" })).toEqual({
      email: "a@b.co",
      displayName: "Ada B",
    });
  });

  it("builds a display name from given and family names", () => {
    expect(sessionIdentityFallback({ given_name: "Ada", family_name: "Lovelace" })).toEqual({
      email: null,
      displayName: "Ada Lovelace",
    });
  });

  it("falls back to preferred_username", () => {
    expect(sessionIdentityFallback({ preferred_username: "ada" })).toEqual({
      email: null,
      displayName: "ada",
    });
  });

  it("ignores non-string and blank claims", () => {
    expect(sessionIdentityFallback({ email: 42, name: "   ", given_name: null })).toEqual({
      email: null,
      displayName: null,
    });
  });

  it("trims the values it does take", () => {
    expect(sessionIdentityFallback({ email: " a@b.co ", name: " Ada " })).toEqual({
      email: "a@b.co",
      displayName: "Ada",
    });
  });
});
