import { PERMISSIONS, registerVerticalManifest, zitadelProjectRolesClaimKey } from "@noname/auth";
import { commerceManifest } from "@noname/verticals/commerce";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installTestJwks, signTestToken } from "../../../domains/auth/testing/test-tokens";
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

function appWithGuard() {
  const app = new Hono();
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
    vi.stubEnv("ZITADEL_PROJECT_ID", "proj-123");
  });

  it("returns 401 without bearer token", async () => {
    const res = await appWithGuard().request("/protected");
    expect(res.status).toBe(401);
  });

  it("returns 403 when JWT lacks auth:manage", async () => {
    const token = signTestToken({
      sub: "user-1",
      [zitadelProjectRolesClaimKey("proj-123")]: { editor: {} },
    });
    const res = await appWithGuard().request("/protected", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
  });

  it("allows admin JWT with auth:manage", async () => {
    const token = signTestToken({
      sub: "user-admin",
      [zitadelProjectRolesClaimKey("proj-123")]: { admin: {} },
    });
    const res = await appWithGuard().request("/protected", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { userId: string };
    expect(body.userId).toBe("user-admin");
  });

  it("rejects a token with a fabricated signature", async () => {
    const body = Buffer.from(
      JSON.stringify({
        sub: "attacker",
        iss: "https://issuer.test",
        aud: "test-client",
        exp: Math.floor(Date.now() / 1000) + 3600,
        [zitadelProjectRolesClaimKey("proj-123")]: { admin: {} },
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
      c.set("orgId", "org-1");
      await next();
    });
    protectedApp.get("/protected", async (c) => {
      const auth = await requireAuthenticatedActor(c);
      if (auth instanceof Response) return auth;
      return c.json({ verticalPermissions: auth.verticalPermissions ?? [] });
    });
    const token = signTestToken({
      sub: "operator-1",
      [zitadelProjectRolesClaimKey("proj-123")]: { "commerce:viewer": {} },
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
});
