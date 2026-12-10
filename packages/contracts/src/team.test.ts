import { describe, expect, it } from "vitest";
import {
  authSessionStatusSchema,
  teamAvatarReadRoute,
  teamAvatarUrl,
  teamPath,
  teamRouteTable,
} from "./team";

/**
 * L57 wire shapes (CON-01): the session DTO carries the caller's own identity, and the team route table carries one
 * descriptor per lifecycle action.
 *
 * These are rendered as data, not prose, because three lanes depend on the exact paths and the exact nullable shape:
 * L59 builds the client requests from `teamRouteTable`, and the account surface reads `email`/`displayName`. L60 adds
 * the avatar identity pair and the stable read URL.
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
  avatarVersion: null,
  avatarVisibility: "team" as const,
};

describe("session identity contract", () => {
  it("accepts identity beside the existing authority fields", () => {
    const parsed = authSessionStatusSchema.parse(SESSION);
    expect(parsed.email).toBe("admin@example.com");
    expect(parsed.displayName).toBe("Ada Admin");
    expect(parsed.avatarUrl).toBeNull();
    expect(parsed.avatarVersion).toBeNull();
    expect(parsed.avatarVisibility).toBe("team");
    // The authority fields are unchanged.
    expect(parsed.roles).toEqual(["admin"]);
    expect(parsed.permissions).toEqual(["auth:manage"]);
    expect(parsed.teamRole).toBe("admin");
  });

  it("accepts a null email, display name and avatar", () => {
    const parsed = authSessionStatusSchema.parse({
      ...SESSION,
      email: null,
      displayName: null,
      avatarUrl: null,
      avatarVersion: null,
    });
    expect(parsed.email).toBeNull();
    expect(parsed.displayName).toBeNull();
  });

  it("requires every identity field to be present: null is an answer, absence is a failed read", () => {
    // L59 tightened this after the client fixtures were updated: the server always sends email/displayName/avatarUrl
    // (null when the IdP has neither), so a body without them is a drifted response, not an older rollout. L60 adds
    // avatarVersion and the tenant visibility policy on the same rule.
    for (const field of [
      "email",
      "displayName",
      "avatarUrl",
      "avatarVersion",
      "avatarVisibility",
    ] as const) {
      const { [field]: _omitted, ...withoutField } = SESSION;
      expect(authSessionStatusSchema.safeParse(withoutField).success, field).toBe(false);
    }
    expect(
      authSessionStatusSchema.safeParse({ ...SESSION, email: null, displayName: null }).success,
    ).toBe(true);
  });

  it("rejects a non-string identity value and an unknown visibility policy", () => {
    expect(authSessionStatusSchema.safeParse({ ...SESSION, email: 42 }).success).toBe(false);
    expect(authSessionStatusSchema.safeParse({ ...SESSION, avatarUrl: 42 }).success).toBe(false);
    expect(authSessionStatusSchema.safeParse({ ...SESSION, avatarVersion: 42 }).success).toBe(
      false,
    );
    expect(
      authSessionStatusSchema.safeParse({ ...SESSION, avatarVisibility: "everyone" }).success,
    ).toBe(false);
  });
});

describe("avatar route descriptors (L60)", () => {
  it("describes the self upload/remove pair and the stable read route", () => {
    expect(teamRouteTable.uploadAvatar).toMatchObject({
      method: "POST",
      path: "/api/auth/:orgId/me/avatar",
    });
    expect(teamRouteTable.removeAvatar).toMatchObject({
      method: "DELETE",
      path: "/api/auth/:orgId/me/avatar",
    });
    expect(teamAvatarReadRoute).toMatchObject({
      method: "GET",
      path: "/api/auth/:orgId/users/:userId/avatar",
    });
    // The upload answers with the stable route, never a storage URL.
    expect(
      teamRouteTable.uploadAvatar.response.parse({
        avatarUrl: "/api/auth/yogastore/users/u-1/avatar?v=abc",
        version: "abc",
      }),
    ).toEqual({ avatarUrl: "/api/auth/yogastore/users/u-1/avatar?v=abc", version: "abc" });
    expect(teamRouteTable.uploadAvatar.response.safeParse({ version: "abc" }).success).toBe(false);
  });

  it("builds the stable URL from the site segment, the user and the version", () => {
    expect(teamAvatarUrl("yogastore", "user 1", "v/1")).toBe(
      "/api/auth/yogastore/users/user%201/avatar?v=v%2F1",
    );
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

  it("describes the self-service profile path under /me, beside the manager route", () => {
    // Two authorities, two descriptors: `updateProfile` is the admin/access-manager target, `updateOwnProfile` is the
    // verified caller editing themselves (no user segment — the server derives it from the session).
    expect(teamRouteTable.updateOwnProfile).toMatchObject({
      method: "PATCH",
      path: "/api/auth/:orgId/me/profile",
    });
    expect(teamPath(teamRouteTable.updateOwnProfile, { orgId: "yogastore" })).toBe(
      "/api/auth/yogastore/me/profile",
    );
    expect(teamRouteTable.updateOwnProfile.response.parse({ ok: true })).toEqual({ ok: true });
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
