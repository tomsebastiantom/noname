import type { StaffRole } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import type { TeamUser } from "../../ports";
import { registerAuthTeamRoutes } from "./team";

/**
 * The admin lifecycle routes (L57): deactivate/reactivate, remove-from-store, reset MFA, admin-initiated password
 * reset, profile edit, and the two guards that must hold at the route boundary — the access-manager cap and the
 * last-admin 1→0 refusal.
 *
 * The routes are driven for real (Hono + the domain error envelope); only the permission guard, the role guard and
 * the identity port are replaced, because each has its own focused test.
 */
const { actorFromRequest, assertCanAssignRoleMock } = vi.hoisted(() => ({
  actorFromRequest: (c: {
    req: { header: (name: string) => string | undefined };
  }): { userId: string; permissions: string[] } => {
    const userId = c.req.header("x-test-actor") ?? "admin-1";
    const actorRole = c.req.header("x-test-permissions") ?? "admin";
    return {
      userId,
      permissions:
        actorRole === "access_manager" ? ["scope:manage"] : ["auth:manage", "scope:manage"],
    };
  },
  assertCanAssignRoleMock: vi.fn(async () => undefined),
}));

vi.mock("./deps", async () => {
  const actual = await vi.importActual<typeof import("./deps")>("./deps");
  return {
    ...actual,
    requireScopeOrAuthManage: (c: unknown) => actorFromRequest(c as never),
  };
});

vi.mock("./role-guards", () => ({
  assertCanAssignRole: (...args: unknown[]) => assertCanAssignRoleMock(...args),
}));

function user(
  userId: string,
  role: StaffRole,
  state = "USER_STATE_ACTIVE",
  email = `${userId}@example.com`,
): TeamUser {
  return { userId, email, displayName: userId.toUpperCase(), state, role, mfaEnrolled: false };
}

let roster: TeamUser[] = [];

function makeIdentity() {
  return {
    listTeamUsers: vi.fn(async () => roster.map((entry) => ({ ...entry }))),
    updateTeamUserRole: vi.fn(async (_orgId: string, userId: string, role: StaffRole) => {
      roster = roster.map((entry) => (entry.userId === userId ? { ...entry, role } : entry));
    }),
    deactivateUser: vi.fn(async (_orgId: string, userId: string) => {
      roster = roster.map((entry) =>
        entry.userId === userId ? { ...entry, state: "USER_STATE_INACTIVE" } : entry,
      );
    }),
    reactivateUser: vi.fn(async (_orgId: string, userId: string) => {
      roster = roster.map((entry) =>
        entry.userId === userId ? { ...entry, state: "USER_STATE_ACTIVE" } : entry,
      );
    }),
    removeStaffRole: vi.fn(async (_orgId: string, userId: string) => {
      roster = roster.filter((entry) => entry.userId !== userId);
    }),
    resetMfa: vi.fn(async () => ({ removed: true })),
    requestPasswordReset: vi.fn(async () => undefined),
    updateProfile: vi.fn(async () => undefined),
  };
}

function app(initial: TeamUser[], options: { audit?: boolean } = {}) {
  roster = initial.map((entry) => ({ ...entry }));
  const identity = makeIdentity();
  const audit = vi.fn(async () => undefined);

  const routes = new Hono();
  routes.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "internal" }, 500));
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  registerAuthTeamRoutes(routes, {
    identity,
    audit: options.audit === false ? undefined : audit,
    tenantSettings: {
      resolveStoreSlug: async (slug: string) => (slug === "org-1" ? "org-1" : null),
    },
  } as never);

  return { routes, identity, audit };
}

type Actor = { actor?: string; permissions?: "admin" | "access_manager" };

function headers(actor: Actor = {}): Record<string, string> {
  return {
    "x-test-actor": actor.actor ?? "admin-1",
    "x-test-permissions": actor.permissions ?? "admin",
  };
}

async function call(
  routes: Hono,
  path: string,
  init: { method?: string; body?: unknown; actor?: Actor } = {},
) {
  const response = await routes.request(path, {
    // POST is the shape of every lifecycle action except the role DELETE and the profile PATCH.
    method: init.method ?? "POST",
    headers: { ...headers(init.actor), "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { response, body: (await response.json()) as Record<string, unknown> };
}

beforeEach(() => {
  assertCanAssignRoleMock.mockReset().mockResolvedValue(undefined);
});

describe("deactivate / reactivate", () => {
  it("deactivates a staff user and audits actor, target and before/after", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response, body } = await call(routes, "/org-1/users/e1/deactivate");

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ ok: true });
    expect(identity.deactivateUser).toHaveBeenCalledWith("org-1", "e1");
    expect(audit).toHaveBeenCalledWith({
      orgId: "org-1",
      action: "auth.user.deactivated",
      actorId: "admin-1",
      subjectId: "e1",
      metadata: {
        targetEmail: "e1@example.com",
        before: { state: "USER_STATE_ACTIVE", role: "editor" },
        after: { state: "USER_STATE_INACTIVE", role: "editor" },
      },
    });
  });

  it("round-trips deactivation and reactivation", async () => {
    const { routes, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    await call(routes, "/org-1/users/e1/deactivate");
    expect(roster.find((entry) => entry.userId === "e1")?.state).toBe("USER_STATE_INACTIVE");

    const { response } = await call(routes, "/org-1/users/e1/reactivate");
    expect(response.status).toBe(200);
    expect(roster.find((entry) => entry.userId === "e1")?.state).toBe("USER_STATE_ACTIVE");
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.reactivated",
        metadata: expect.objectContaining({
          before: { state: "USER_STATE_INACTIVE", role: "editor" },
          after: { state: "USER_STATE_ACTIVE", role: "editor" },
        }),
      }),
    );
  });

  it("returns 404 and calls nothing for a user with no staff role", async () => {
    const { routes, identity } = app([user("admin-1", "admin")]);

    const { response } = await call(routes, "/org-1/users/ghost/deactivate");

    expect(response.status).toBe(404);
    expect(identity.deactivateUser).not.toHaveBeenCalled();
  });

  it("refuses before changing anything when the audit sink is not configured", async () => {
    const { routes, identity } = app([user("admin-1", "admin"), user("e1", "editor")], {
      audit: false,
    });

    const { response } = await call(routes, "/org-1/users/e1/deactivate");

    expect(response.status).toBe(503);
    expect(identity.deactivateUser).not.toHaveBeenCalled();
  });
});

describe("remove from store", () => {
  it("clears the staff role without deleting the account and audits the transition", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response, body } = await call(routes, "/org-1/users/e1/role", { method: "DELETE" });

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ ok: true });
    expect(identity.removeStaffRole).toHaveBeenCalledWith("org-1", "e1");
    // The account is still there; only the staff grant is gone.
    expect(identity.removeStaffRole).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.staff_role_removed",
        actorId: "admin-1",
        subjectId: "e1",
        metadata: expect.objectContaining({
          before: { state: "USER_STATE_ACTIVE", role: "editor" },
          after: { state: "USER_STATE_ACTIVE", role: null },
        }),
      }),
    );
  });
});

describe("role change audit and guard", () => {
  it("audits a role change with before/after", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("p1", "publisher")]);

    const { response } = await call(routes, "/org-1/users/p1/role", {
      method: "PUT",
      body: { role: "editor" },
    });

    expect(response.status).toBe(200);
    expect(identity.updateTeamUserRole).toHaveBeenCalledWith("org-1", "p1", "editor");
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.role_changed",
        metadata: expect.objectContaining({
          before: { state: "USER_STATE_ACTIVE", role: "publisher" },
          after: { state: "USER_STATE_ACTIVE", role: "editor" },
        }),
      }),
    );
  });

  it("still refuses a role the caller may not assign, before any write or audit", async () => {
    assertCanAssignRoleMock.mockRejectedValueOnce(
      new ValidationError("role", "Cannot assign this role"),
    );
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response, body } = await call(routes, "/org-1/users/e1/role", {
      method: "PUT",
      body: { role: "admin" },
    });

    expect(response.status).toBe(400);
    expect(String(body.error)).toContain("Cannot assign this role");
    expect(identity.updateTeamUserRole).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
});

describe("last-admin guard (1 → 0)", () => {
  it("refuses demoting the only active admin", async () => {
    const { routes, identity, audit } = app([user("a1", "admin")]);

    const { response, body } = await call(routes, "/org-1/users/a1/role", {
      method: "PUT",
      body: { role: "editor" },
      actor: { actor: "a1" },
    });

    expect(response.status).toBe(400);
    expect(String(body.error).toLowerCase()).toContain("add another admin first");
    expect(identity.updateTeamUserRole).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("refuses removing the staff role of the only active admin", async () => {
    const { routes, identity } = app([user("a1", "admin")]);

    const { response, body } = await call(routes, "/org-1/users/a1/role", {
      method: "DELETE",
      actor: { actor: "a1" },
    });

    expect(response.status).toBe(400);
    expect(String(body.error).toLowerCase()).toContain("add another admin first");
    expect(identity.removeStaffRole).not.toHaveBeenCalled();
  });

  it("refuses deactivating the only active admin", async () => {
    const { routes, identity } = app([user("a1", "admin")]);

    const { response, body } = await call(routes, "/org-1/users/a1/deactivate", {
      actor: { actor: "a1" },
    });

    expect(response.status).toBe(400);
    expect(String(body.error).toLowerCase()).toContain("add another admin first");
    expect(identity.deactivateUser).not.toHaveBeenCalled();
  });

  it("allows self-demotion when another active admin remains", async () => {
    const { routes, identity } = app([user("a1", "admin"), user("a2", "admin")]);

    const { response } = await call(routes, "/org-1/users/a1/role", {
      method: "PUT",
      body: { role: "editor" },
      actor: { actor: "a1" },
    });

    expect(response.status).toBe(200);
    expect(identity.updateTeamUserRole).toHaveBeenCalledWith("org-1", "a1", "editor");
  });

  it("does not count an inactive admin as the remaining admin", async () => {
    const { routes, identity } = app([
      user("a1", "admin"),
      user("a2", "admin", "USER_STATE_INACTIVE"),
    ]);

    const { response } = await call(routes, "/org-1/users/a1/deactivate", {
      actor: { actor: "a2" },
    });

    expect(response.status).toBe(400);
    expect(identity.deactivateUser).not.toHaveBeenCalled();
  });

  it("serializes concurrent demotions so two admins cannot race to zero", async () => {
    const { routes } = app([user("a1", "admin"), user("a2", "admin")]);

    const [first, second] = await Promise.all([
      call(routes, "/org-1/users/a1/role", {
        method: "PUT",
        body: { role: "editor" },
        actor: { actor: "a2" },
      }),
      call(routes, "/org-1/users/a2/role", {
        method: "PUT",
        body: { role: "editor" },
        actor: { actor: "a1" },
      }),
    ]);

    expect([first.response.status, second.response.status].sort()).toEqual([200, 400]);
    expect(roster.filter((entry) => entry.role === "admin")).toHaveLength(1);
  });
});

describe("access-manager cap", () => {
  it("refuses an access manager deactivating an admin", async () => {
    const { routes, identity, audit } = app([user("a1", "admin"), user("am", "access_manager")]);

    const { response, body } = await call(routes, "/org-1/users/a1/deactivate", {
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(String(body.error)).toContain(
      "Only a store admin may perform account actions on a store admin",
    );
    expect(identity.deactivateUser).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("refuses an access manager resetting an admin's MFA", async () => {
    const { routes, identity } = app([user("a1", "admin"), user("am", "access_manager")]);

    const { response } = await call(routes, "/org-1/users/a1/mfa/reset", {
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(identity.resetMfa).not.toHaveBeenCalled();
  });

  it("refuses an access manager reactivating an admin", async () => {
    const { routes, identity } = app([
      user("a1", "admin", "USER_STATE_INACTIVE"),
      user("am", "access_manager"),
    ]);

    const { response } = await call(routes, "/org-1/users/a1/reactivate", {
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(identity.reactivateUser).not.toHaveBeenCalled();
  });

  it("refuses an access manager changing an admin's role", async () => {
    const { routes, identity } = app([user("a1", "admin"), user("am", "access_manager")]);

    const { response } = await call(routes, "/org-1/users/a1/role", {
      method: "PUT",
      body: { role: "editor" },
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(identity.updateTeamUserRole).not.toHaveBeenCalled();
  });

  it("refuses an access manager sending an admin a password reset", async () => {
    const { routes, identity } = app([user("a1", "admin"), user("am", "access_manager")]);

    const { response } = await call(routes, "/org-1/users/a1/password-reset", {
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(identity.requestPasswordReset).not.toHaveBeenCalled();
  });

  it("refuses an access manager editing an admin's profile", async () => {
    const { routes, identity } = app([user("a1", "admin"), user("am", "access_manager")]);

    const { response } = await call(routes, "/org-1/users/a1/profile", {
      method: "PATCH",
      body: { displayName: "Renamed" },
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(identity.updateProfile).not.toHaveBeenCalled();
  });

  it("lets an access manager manage a non-admin", async () => {
    const { routes, identity } = app([
      user("a1", "admin"),
      user("am", "access_manager"),
      user("e1", "editor"),
    ]);

    const { response } = await call(routes, "/org-1/users/e1/deactivate", {
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(200);
    expect(identity.deactivateUser).toHaveBeenCalledWith("org-1", "e1");
  });
});

describe("reset MFA", () => {
  it("reports whether a factor was removed and audits the reset", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response, body } = await call(routes, "/org-1/users/e1/mfa/reset");

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ ok: true, removed: true });
    expect(identity.resetMfa).toHaveBeenCalledWith("org-1", "e1");
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.mfa_reset",
        metadata: expect.objectContaining({
          before: { mfaEnrolled: false, state: "USER_STATE_ACTIVE", role: "editor" },
          after: { mfaEnrolled: false, removed: true },
        }),
      }),
    );
  });
});

describe("admin-initiated password reset", () => {
  it("reuses the existing password-reset request path with the target's email", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response } = await call(routes, "/org-1/users/e1/password-reset");

    expect(response.status).toBe(200);
    expect(identity.requestPasswordReset).toHaveBeenCalledWith({
      orgId: "org-1",
      email: "e1@example.com",
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.password_reset_requested",
        subjectId: "e1",
        metadata: expect.objectContaining({ targetEmail: "e1@example.com" }),
      }),
    );
  });
});

describe("profile update", () => {
  it("updates the display name and audits before/after", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response } = await call(routes, "/org-1/users/e1/profile", {
      method: "PATCH",
      body: { displayName: "  Ada Lovelace  " },
    });

    expect(response.status).toBe(200);
    expect(identity.updateProfile).toHaveBeenCalledWith("org-1", "e1", {
      displayName: "Ada Lovelace",
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.profile_updated",
        metadata: expect.objectContaining({
          before: { displayName: "E1" },
          after: { displayName: "Ada Lovelace" },
        }),
      }),
    );
  });

  it("refuses a blank display name before calling the port", async () => {
    const { routes, identity } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response } = await call(routes, "/org-1/users/e1/profile", {
      method: "PATCH",
      body: { displayName: "   " },
    });

    expect(response.status).toBe(400);
    expect(identity.updateProfile).not.toHaveBeenCalled();
  });
});
