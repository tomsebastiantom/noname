import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import { registerAuthTeamRoutes } from "./team";

/**
 * Anonymous avatar reads are rate-limited per client address and tenant (H1).
 *
 * The edge forwards the address it observed as `x-client-address` (mapping `cf-connecting-ip`); a direct/proxied call
 * may only have `cf-connecting-ip` or `x-forwarded-for`. The bucket is charged **before** the tenant visibility read,
 * for every read that is not a same-org authenticated caller — including a valid token from another tenant and an
 * invalid token. A refusal must not consult the pointer or storage.
 */
const requireAuthenticatedUserMock = vi.fn();

vi.mock("../../../../kernel/auth/http/guards", async () => {
  const actual = await vi.importActual<typeof import("../../../../kernel/auth/http/guards")>(
    "../../../../kernel/auth/http/guards",
  );
  return { ...actual, requireAuthenticatedUser: (c: never) => requireAuthenticatedUserMock(c) };
});

const IMAGE = { bytes: Buffer.from("webp"), contentType: "image/webp", version: "v1" };

function app(options: {
  visibility?: "team" | "public";
  image?: typeof IMAGE | null;
  admission?: { allowed: boolean; retryAfterSeconds: number } | Error;
}) {
  const calls: string[] = [];
  const readLimit = vi.fn(async () => {
    calls.push("limit");
    if (options.admission instanceof Error) throw options.admission;
    return options.admission ?? { allowed: true, retryAfterSeconds: 0 };
  });
  const getAvatarImage = vi.fn(async () => (options.image === undefined ? IMAGE : options.image));
  const getTeamUserRole = vi.fn(async () => "admin");
  const getAvatarVisibility = vi.fn(async () => {
    calls.push("visibility");
    return options.visibility ?? "public";
  });
  const routes = new Hono();
  routes.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "internal" }, 500));
  routes.use("*", async (c, next) => {
    c.set("orgId", c.req.header("x-test-org") ?? "org-1");
    await next();
  });
  registerAuthTeamRoutes(routes, {
    identity: {
      getAvatarVisibility,
      getAvatarImage,
      getTeamUserRole,
    },
    tenantSettings: {
      resolveStoreSlug: async (slug: string) => (slug === "yogastore" ? "org-1" : null),
    },
    withOrgLock: async (_orgId, work) => work(),
    avatarAnonymousReadRateLimit: readLimit,
  } as never);
  return { routes, readLimit, getAvatarImage, getTeamUserRole, getAvatarVisibility, calls };
}

beforeEach(() => {
  requireAuthenticatedUserMock
    .mockReset()
    .mockImplementation(async () =>
      Response.json({ error: "Authentication required" }, { status: 401 }),
    );
});

describe("anonymous avatar read admission (H1)", () => {
  it("charges the address the edge observed, before the visibility read, and serves under the limit", async () => {
    const { routes, readLimit, calls } = app({});
    const response = await routes.request("/yogastore/users/user-1/avatar?v=v1", {
      headers: { "x-client-address": "203.0.113.7" },
    });

    expect(response.status).toBe(200);
    expect(readLimit).toHaveBeenCalledWith("org-1", "203.0.113.7");
    // H1 round 2: the settings/visibility read is behind admission.
    expect(calls).toEqual(["limit", "visibility"]);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=0, must-revalidate");
  });

  it("falls back to the first forwarded hop when the edge header is absent", async () => {
    const { routes, readLimit } = app({});
    await routes.request("/yogastore/users/user-1/avatar", {
      headers: { "x-forwarded-for": "198.51.100.9, 10.0.0.1" },
    });

    expect(readLimit).toHaveBeenCalledWith("org-1", "198.51.100.9");
  });

  it("accepts cf-connecting-ip directly when the edge header is absent", async () => {
    const { routes, readLimit } = app({});
    await routes.request("/yogastore/users/user-1/avatar", {
      headers: { "cf-connecting-ip": "192.0.2.44" },
    });

    expect(readLimit).toHaveBeenCalledWith("org-1", "192.0.2.44");
  });

  it("refuses over the limit with 429, Retry-After and no visibility or storage read", async () => {
    const { routes, getAvatarImage, getAvatarVisibility } = app({
      admission: { allowed: false, retryAfterSeconds: 17 },
    });
    const response = await routes.request("/yogastore/users/user-1/avatar?v=v1", {
      headers: { "x-client-address": "203.0.113.7" },
    });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("17");
    // A shared cache must not keep the refusal for the next client behind the same address.
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(getAvatarVisibility).not.toHaveBeenCalled();
    expect(getAvatarImage).not.toHaveBeenCalled();
  });

  it("does not charge a same-org authenticated request: the edge forwards the credential", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({
      userId: "user-1",
      userToken: "token",
      payload: { sub: "user-1" },
    });
    const { routes, readLimit } = app({});
    const response = await routes.request("/yogastore/users/user-1/avatar", {
      headers: { authorization: "Bearer token", "x-client-address": "203.0.113.7" },
    });

    expect(response.status).toBe(200);
    expect(readLimit).not.toHaveBeenCalled();
  });

  it("charges a valid token from another org: it is an anonymous read of this tenant", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({
      userId: "foreign-1",
      userToken: "token",
      payload: { sub: "foreign-1" },
    });
    const { routes, readLimit } = app({});
    const response = await routes.request("/yogastore/users/user-1/avatar", {
      headers: {
        authorization: "Bearer foreign-token",
        "x-test-org": "org-2",
        "x-client-address": "203.0.113.7",
      },
    });

    expect(response.status).toBe(200);
    expect(readLimit).toHaveBeenCalledWith("org-1", "203.0.113.7");
  });

  it("charges a public read that presents an invalid token, so a bogus header is not a bypass", async () => {
    // The default mock answers 401: the credential did not identify anyone, so the read is anonymous.
    const { routes, getAvatarImage } = app({
      admission: { allowed: false, retryAfterSeconds: 17 },
    });
    const response = await routes.request("/yogastore/users/user-1/avatar", {
      headers: { authorization: "Bearer bogus", "x-client-address": "203.0.113.7" },
    });

    expect(response.status).toBe(429);
    expect(getAvatarImage).not.toHaveBeenCalled();
  });

  it("does not apply to a team-mode caller: the credential is verified and the read is private", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({
      userId: "user-1",
      userToken: "token",
      payload: { sub: "user-1" },
    });
    const { routes, readLimit } = app({ visibility: "team" });

    expect((await routes.request("/yogastore/users/user-1/avatar")).status).toBe(200);
    // Same-org authenticated: not charged. (An anonymous team read is charged before the 401 by design.)
    expect(readLimit).not.toHaveBeenCalled();
  });

  it("serves without charging when the request carries no address at all", async () => {
    const { routes, readLimit } = app({});

    expect((await routes.request("/yogastore/users/user-1/avatar")).status).toBe(200);
    expect(readLimit).not.toHaveBeenCalled();
  });

  it("still answers 404 for a missing avatar after admission", async () => {
    const { routes } = app({ image: null });

    const response = await routes.request("/yogastore/users/user-1/avatar", {
      headers: { "x-client-address": "203.0.113.7" },
    });
    expect(response.status).toBe(404);
  });
});
