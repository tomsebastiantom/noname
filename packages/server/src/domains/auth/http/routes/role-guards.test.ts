import { zitadelProjectRolesClaimKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installTestJwks, signTestToken } from "../../testing/test-tokens";
import { assertCanAssignRole } from "./role-guards";

/**
 * D-005 review: role assignment is decided from the caller's platform roles **in the acting org**.
 * The parent guard omitted `actingOrgId`, so the new org-aware parser returned no roles and every
 * assignment/removal answered 400.
 */
describe("assertCanAssignRole", () => {
  beforeEach(() => {
    installTestJwks();
    vi.stubEnv("ZITADEL_PROJECT_ID", "proj-123");
  });

  function appFor(orgId: string) {
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("orgId", orgId);
      await next();
    });
    app.get("/", async (c) => {
      try {
        await assertCanAssignRole(c, "admin");
        return c.json({ ok: true });
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : "refused" }, 400);
      }
    });
    return app;
  }

  function adminToken(grantOrgIds: string[]) {
    return signTestToken({
      sub: "admin-1",
      [zitadelProjectRolesClaimKey("proj-123")]: {
        admin: Object.fromEntries(grantOrgIds.map((orgId) => [orgId, "Tenant"])),
      },
    });
  }

  it("resolves the caller's admin role in the acting org and allows the assignment", async () => {
    const token = adminToken(["org-1"]);
    const response = await appFor("org-1").request("/", {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(response.status).toBe(200);
  });

  it("refuses the assignment when the admin grant belongs to another org", async () => {
    const token = adminToken(["org-1"]);
    const response = await appFor("org-2").request("/", {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.any(String) });
  });
});
