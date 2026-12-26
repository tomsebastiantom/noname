import { PERMISSIONS, registerVerticalManifest, zitadelProjectRolesClaimKey } from "@noname/auth";
import { commerceManifest } from "@noname/verticals/commerce";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installTestJwks, signTestToken } from "../../../domains/auth/testing/test-tokens";
import { clearProjectRolesCache } from "../service-authorizations";
import { listProjectAuthorizations } from "../zitadel/authorizations";
import { requireAuthenticatedActor, requirePermission } from "./guards";

vi.mock("../../runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: vi.fn(() => "proj-123"),
}));

vi.mock("../zitadel/authorizations", () => ({
  listProjectAuthorizations: vi.fn(async () => {
    throw new Error("ZITADEL authorization lookup should not run for a token with role claims");
  }),
}));

registerVerticalManifest(commerceManifest);

const ORG_A = "org-a";
const ORG_B = "org-b";

function appWithGuard() {
  const app = new Hono();
  app.use("*", async (c, next) => {
    // The origin's org middleware resolves this from the edge-signed header; the tests supply it
    // directly so the acting org is explicit.
    c.set("orgId", c.req.header("x-org-id") ?? ORG_A);
    await next();
  });
  app.get("/protected", async (c) => {
    const auth = await requirePermission(c, PERMISSIONS.AUTH_MANAGE);
    if (auth instanceof Response) return auth;
    return c.json({ ok: true, userId: auth.userId });
  });
  return app;
}

describe("requirePermission", () => {
  beforeEach(() => {
    installTestJwks();
    vi.clearAllMocks();
    vi.stubEnv("ZITADEL_PROJECT_ID", "proj-123");
    clearProjectRolesCache();
  });

  it("returns 401 without bearer token", async () => {
    const res = await appWithGuard().request("/protected");
    expect(res.status).toBe(401);
  });

  it("returns 403 when JWT lacks auth:manage", async () => {
    const token = signTestToken({
      sub: "user-1",
      [zitadelProjectRolesClaimKey("proj-123")]: { editor: { [ORG_A]: "Tenant A" } },
    });
    const res = await appWithGuard().request("/protected", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
  });

  it("allows admin JWT with auth:manage for the acting org", async () => {
    const token = signTestToken({
      sub: "user-admin",
      [zitadelProjectRolesClaimKey("proj-123")]: { admin: { [ORG_A]: "Tenant A" } },
    });
    const res = await appWithGuard().request("/protected", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { userId: string };
    expect(body.userId).toBe("user-admin");
  });

  it("rejects an org-A grant when the request acts for org B (D-005)", async () => {
    const token = signTestToken({
      sub: "user-admin",
      [zitadelProjectRolesClaimKey("proj-123")]: { admin: { [ORG_A]: "Tenant A" } },
    });
    const res = await appWithGuard().request("/protected", {
      headers: { Authorization: `Bearer ${token}`, "x-org-id": ORG_B },
    });
    expect(res.status).toBe(403);
    // A token that carries a role claim is not a role-less service account: no live grant read.
    expect(listProjectAuthorizations).not.toHaveBeenCalled();
  });

  it("does not let a platform-org grant authorize a tenant request (D-005)", async () => {
    const token = signTestToken({
      sub: "platform-admin",
      [zitadelProjectRolesClaimKey("proj-123")]: { admin: { "platform-org": "Platform" } },
    });
    const res = await appWithGuard().request("/protected", {
      headers: { Authorization: `Bearer ${token}`, "x-org-id": ORG_A },
    });
    expect(res.status).toBe(403);
    expect(listProjectAuthorizations).not.toHaveBeenCalled();
  });

  it("does not read an unrelated project's claim when the platform project is unconfigured (P2)", async () => {
    const previousPlatformOrg = process.env.PLATFORM_ORG_ID;
    const previousPlatformProject = process.env.ZITADEL_PLATFORM_PROJECT_ID;
    process.env.PLATFORM_ORG_ID = "platform-org";
    delete process.env.ZITADEL_PLATFORM_PROJECT_ID;
    try {
      const token = signTestToken({
        sub: "platform-admin",
        [zitadelProjectRolesClaimKey("unrelated-project")]: {
          admin: { "platform-org": "Platform" },
        },
      });
      const res = await appWithGuard().request("/protected", {
        headers: { Authorization: `Bearer ${token}`, "x-org-id": "platform-org" },
      });
      expect(res.status).toBe(403);
      // projectId is undefined -> no grant lookup either.
      expect(listProjectAuthorizations).not.toHaveBeenCalled();
    } finally {
      if (previousPlatformOrg === undefined) delete process.env.PLATFORM_ORG_ID;
      else process.env.PLATFORM_ORG_ID = previousPlatformOrg;
      if (previousPlatformProject === undefined) delete process.env.ZITADEL_PLATFORM_PROJECT_ID;
      else process.env.ZITADEL_PLATFORM_PROJECT_ID = previousPlatformProject;
    }
  });

  it("rejects a token with a fabricated signature", async () => {
    const body = Buffer.from(
      JSON.stringify({
        sub: "attacker",
        iss: "https://issuer.test",
        aud: "test-client",
        exp: Math.floor(Date.now() / 1000) + 3600,
        [zitadelProjectRolesClaimKey("proj-123")]: { admin: { [ORG_A]: "Tenant A" } },
      }),
    ).toString("base64url");
    const res = await appWithGuard().request("/protected", {
      headers: { Authorization: `Bearer header.${body}.sig` },
    });
    expect(res.status).toBe(401);
  });

  it("does not treat a token carrying only declared vertical roles as a role-less service account", async () => {
    const protectedApp = new Hono();
    protectedApp.use("*", async (c, next) => {
      c.set("orgId", ORG_A);
      await next();
    });
    protectedApp.get("/protected", async (c) => {
      const auth = await requireAuthenticatedActor(c);
      if (auth instanceof Response) return auth;
      return c.json({ verticalPermissions: auth.verticalPermissions ?? [] });
    });
    const token = signTestToken({
      sub: "operator-1",
      [zitadelProjectRolesClaimKey("proj-123")]: { "commerce:viewer": { [ORG_A]: "Tenant A" } },
    });

    const res = await protectedApp.request("/protected", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect((await res.json()) as { verticalPermissions: string[] }).toEqual({
      verticalPermissions: ["commerce:orders_view"],
    });
    expect(listProjectAuthorizations).not.toHaveBeenCalled();
  });

  it("resolves a tenant service account's eval_reader grant server-side (D-004)", async () => {
    vi.mocked(listProjectAuthorizations).mockResolvedValueOnce([
      { user: { id: "sa-1" }, roles: [{ key: "eval_reader" }] },
    ]);
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("orgId", ORG_A);
      await next();
    });
    app.get("/runtime", async (c) => {
      const auth = await requirePermission(c, PERMISSIONS.RUNTIME_READ);
      if (auth instanceof Response) return auth;
      return c.json({ permissions: auth.permissions });
    });
    const token = signTestToken({ sub: "sa-1" });

    const res = await app.request("/runtime", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(listProjectAuthorizations).toHaveBeenCalledWith(ORG_A, "proj-123");
  });

  it("fails closed when the server-side grant lookup fails (D-004)", async () => {
    vi.mocked(listProjectAuthorizations).mockRejectedValueOnce(new Error("zitadel unavailable"));
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("orgId", ORG_A);
      await next();
    });
    app.get("/runtime", async (c) => {
      const auth = await requirePermission(c, PERMISSIONS.RUNTIME_READ);
      if (auth instanceof Response) return auth;
      return c.json({ permissions: auth.permissions });
    });
    const token = signTestToken({ sub: "sa-1" });

    const res = await app.request("/runtime", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
  });
});
