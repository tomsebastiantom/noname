import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import { registerAuthTeamRoutes } from "./team";

/**
 * `PATCH /:orgId/me/profile` (L59): the account page's self display-name edit.
 *
 * The only write on the account surface, and deliberately the narrowest one: the target is the **verified session
 * user** (a body id is not an input at all), the caller needs no admin capability, and the audit row names a human
 * acting on themselves. Email, username and password stay on their own flows.
 *
 * Driven for real (Hono + the domain error envelope); the token guard, the lock and the audit sink are the seams.
 */
const requireAuthenticatedUserMock = vi.fn();

vi.mock("../../../../kernel/auth/http/guards", async () => {
  const actual = await vi.importActual<typeof import("../../../../kernel/auth/http/guards")>(
    "../../../../kernel/auth/http/guards",
  );
  return {
    ...actual,
    requireAuthenticatedUser: (c: never) => requireAuthenticatedUserMock(c),
  };
});

function app(options: { audit?: boolean } = {}) {
  const identity = {
    listTeamUsers: vi.fn(async () => []),
    updateProfile: vi.fn(async () => undefined),
  };
  const audit = vi.fn(async () => undefined);
  const withOrgLock = vi.fn(async (_orgId: string, work: () => Promise<unknown>) => work());

  const routes = new Hono();
  routes.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "internal" }, 500));
  routes.use("*", async (c, next) => {
    // The acting org the edge attests; overridable so the cross-tenant guard can be exercised.
    c.set("orgId", c.req.header("x-test-org") ?? "org-1");
    await next();
  });
  registerAuthTeamRoutes(routes, {
    identity,
    audit: options.audit === false ? undefined : audit,
    withOrgLock,
    tenantSettings: {
      resolveStoreSlug: async (slug: string) => (slug === "org-1" ? "org-1" : null),
    },
  } as never);

  return { routes, identity, audit, withOrgLock };
}

async function patchProfile(
  routes: Hono,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const response = await routes.request(path, {
    method: "PATCH",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { response, body: (await response.json()) as Record<string, unknown> };
}

beforeEach(() => {
  requireAuthenticatedUserMock.mockReset().mockResolvedValue({
    userId: "user-1",
    userToken: "token",
    payload: { sub: "user-1", email: "me@example.com" },
  });
});

describe("PATCH /:orgId/me/profile — self only", () => {
  it("edits the verified session user and audits actor and target as the same person", async () => {
    const { routes, identity, audit } = app();

    const { response, body } = await patchProfile(routes, "/org-1/me/profile", {
      displayName: "  Ada Lovelace  ",
    });

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ ok: true });
    // Trimmed at the boundary, exactly as `teamProfileUpdateSchema` promises.
    expect(identity.updateProfile).toHaveBeenCalledWith("org-1", "user-1", {
      displayName: "Ada Lovelace",
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        action: "auth.user.profile_updated",
        actorType: "user",
        subjectType: "user",
        actorId: "user-1",
        subjectId: "user-1",
        occurredAt: expect.any(Date),
        metadata: {
          targetEmail: "me@example.com",
          after: { displayName: "Ada Lovelace" },
        },
      }),
    );
  });

  it("ignores a body id — the session is the target, so a caller cannot rename someone else", async () => {
    const { routes, identity, audit } = app();

    await patchProfile(routes, "/org-1/me/profile", {
      userId: "victim-1",
      id: "victim-1",
      displayName: "Renamed",
    });

    expect(identity.updateProfile).toHaveBeenCalledWith("org-1", "user-1", {
      displayName: "Renamed",
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: "user-1", subjectId: "user-1" }),
    );
  });

  it("refuses a caller acting for another org (the org join, not just the token)", async () => {
    const { routes, identity, audit } = app();

    const { response } = await patchProfile(
      routes,
      "/org-1/me/profile",
      { displayName: "Ada" },
      { "x-test-org": "org-2" },
    );

    // 404, not 403: the caller has no business knowing whether that tenant exists.
    expect(response.status).toBe(404);
    expect(identity.updateProfile).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("needs no admin capability: the token guard is the whole authority", async () => {
    const { routes, identity } = app();

    const { response } = await patchProfile(routes, "/org-1/me/profile", {
      displayName: "Customer Name",
    });

    expect(response.status).toBe(200);
    expect(identity.updateProfile).toHaveBeenCalledTimes(1);
  });

  it("refuses an unauthenticated caller before it writes", async () => {
    requireAuthenticatedUserMock.mockResolvedValueOnce(
      Response.json({ error: "Authentication required" }, { status: 401 }),
    );
    const { routes, identity } = app();

    const { response } = await patchProfile(routes, "/org-1/me/profile", {
      displayName: "Ada",
    });

    expect(response.status).toBe(401);
    expect(identity.updateProfile).not.toHaveBeenCalled();
  });

  it("refuses an empty display name", async () => {
    const { routes, identity } = app();

    const { response } = await patchProfile(routes, "/org-1/me/profile", {
      displayName: "   ",
    });

    expect(response.status).toBe(400);
    expect(identity.updateProfile).not.toHaveBeenCalled();
  });

  it("refuses the action when no audit sink is configured", async () => {
    const { routes, identity } = app({ audit: false });

    const { response } = await patchProfile(routes, "/org-1/me/profile", {
      displayName: "Ada",
    });

    expect(response.status).toBe(503);
    expect(identity.updateProfile).not.toHaveBeenCalled();
  });

  it("404s an unknown store", async () => {
    const { routes, identity } = app();

    const { response } = await patchProfile(routes, "/other-store/me/profile", {
      displayName: "Ada",
    });

    expect(response.status).toBe(404);
    expect(identity.updateProfile).not.toHaveBeenCalled();
  });
});
