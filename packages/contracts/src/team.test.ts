import { describe, expect, it } from "vitest";
import { authSessionStatusSchema, teamPath, teamRouteTable } from "./team";

/**
 * L57 wire shapes (CON-01): the session DTO carries the caller's own identity, and the team route table carries one
 * descriptor per lifecycle action.
 *
 * These are rendered as data, not prose, because three lanes depend on the exact paths and the exact nullable shape:
 * L59 builds the client requests from `teamRouteTable`, and the account surface reads `email`/`displayName`.
 */
const SESSION = {
  userId: "user-1",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["admin"],
  permissions: ["auth:manage"],
  teamRole: "admin",
  email: "admin@example.com",
  displayName: "Ada Admin",
  avatarUrl: null,
};

describe("session identity contract", () => {
  it("accepts identity beside the existing authority fields", () => {
    const parsed = authSessionStatusSchema.parse(SESSION);
    expect(parsed.email).toBe("admin@example.com");
    expect(parsed.displayName).toBe("Ada Admin");
    expect(parsed.avatarUrl).toBeNull();
    // The authority fields are unchanged.
    expect(parsed.roles).toEqual(["admin"]);
    expect(parsed.permissions).toEqual(["auth:manage"]);
    expect(parsed.teamRole).toBe("admin");
  });

  it("accepts a null email and display name", () => {
    const parsed = authSessionStatusSchema.parse({
      ...SESSION,
      email: null,
      displayName: null,
      avatarUrl: null,
    });
    expect(parsed.email).toBeNull();
    expect(parsed.displayName).toBeNull();
  });

  it("accepts an omitted avatarUrl", () => {
    const { avatarUrl: _avatarUrl, ...withoutAvatar } = SESSION;
    expect(authSessionStatusSchema.safeParse(withoutAvatar).success).toBe(true);
  });

  it("still parses a session body from before the identity rollout", () => {
    // The server always sends email/displayName (null when the IdP has neither), but a client built before that
    // rollout must keep parsing; the fields are additive, never a renamed authority field.
    const legacy = {
      userId: "user-1",
      requireMfaForAdmin: false,
      mfaEnrolled: true,
      roles: ["admin"],
      permissions: ["auth:manage"],
      teamRole: "admin",
    };
    expect(authSessionStatusSchema.safeParse(legacy).success).toBe(true);
  });

  it("rejects a non-string identity value", () => {
    expect(authSessionStatusSchema.safeParse({ ...SESSION, email: 42 }).success).toBe(false);
    expect(authSessionStatusSchema.safeParse({ ...SESSION, avatarUrl: 42 }).success).toBe(false);
  });
});

describe("lifecycle route descriptors", () => {
  it("describes the six lifecycle paths under /api/auth/:orgId/users/:userId", () => {
    expect(teamRouteTable.deactivate).toMatchObject({
      method: "POST",
      path: "/api/auth/:orgId/users/:userId/deactivate",
    });
    expect(teamRouteTable.reactivate).toMatchObject({
      method: "POST",
      path: "/api/auth/:orgId/users/:userId/reactivate",
    });
    expect(teamRouteTable.removeRole).toMatchObject({
      method: "DELETE",
      path: "/api/auth/:orgId/users/:userId/role",
    });
    expect(teamRouteTable.resetMfa).toMatchObject({
      method: "POST",
      path: "/api/auth/:orgId/users/:userId/mfa/reset",
    });
    expect(teamRouteTable.passwordReset).toMatchObject({
      method: "POST",
      path: "/api/auth/:orgId/users/:userId/password-reset",
    });
    expect(teamRouteTable.updateProfile).toMatchObject({
      method: "PATCH",
      path: "/api/auth/:orgId/users/:userId/profile",
    });
  });

  it("parses a plain lifecycle acknowledgement and refuses a malformed one", () => {
    expect(teamRouteTable.deactivate.response.parse({ ok: true })).toEqual({ ok: true });
    expect(teamRouteTable.deactivate.response.safeParse({ ok: false }).success).toBe(false);
    expect(teamRouteTable.removeRole.response.safeParse({}).success).toBe(false);
  });

  it("carries the MFA reset outcome so the client can say whether a factor was removed", () => {
    expect(teamRouteTable.resetMfa.response.parse({ ok: true, removed: true })).toEqual({
      ok: true,
      removed: true,
    });
    expect(teamRouteTable.resetMfa.response.safeParse({ ok: true }).success).toBe(false);
  });

  it("describes the invite response as the created user id", () => {
    // The route returns `{ userId }` (identity.inviteTeamUser), not a full team row; L59 builds its client call from
    // this descriptor, so a wrong schema fails its parse rather than the typecheck.
    expect(teamRouteTable.invite.response.parse({ userId: "user-1" })).toEqual({
      userId: "user-1",
    });
    expect(teamRouteTable.invite.response.safeParse({}).success).toBe(false);
  });

  it("fills org and user parameters, encoding each", () => {
    expect(teamPath(teamRouteTable.deactivate, { orgId: "yogastore", userId: "user 1" })).toBe(
      "/api/auth/yogastore/users/user%201/deactivate",
    );
    expect(teamPath(teamRouteTable.resetMfa, { orgId: "yogastore", userId: "user-1" })).toBe(
      "/api/auth/yogastore/users/user-1/mfa/reset",
    );
  });
});
