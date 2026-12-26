import { describe, expect, it, vi } from "vitest";
import { roleKeysFromTokenPayload, zitadelProjectRolesClaimKey } from "../jwt/roles";
import { PERMISSIONS } from "../permissions";
import { registerVerticalManifest } from "../vertical-permissions";
import {
  permissionsFromJwt,
  resolveAuthContextFromVerifiedPayload,
  resolveIdentityFromTokenPayload,
  resolveRolesFromTokenPayload,
  rolesFromJwt,
  teamRoleFromJwt,
  verticalPermissionsFromJwt,
  verticalRoleKeysFromJwt,
} from "./resolve-auth-context";
import { rolesFromUserinfo } from "./userinfo";

const PROJECT_ID = "proj-123";
const ORG_A = "org-a";
const ORG_B = "org-b";

// The vertical a test payload carries: a role key that is NOT a platform role, and the bundle it grants.
registerVerticalManifest({
  id: "shop",
  permissions: [{ key: "shop:read", description: "read the shop panel" }],
  roles: { "shop:viewer": ["shop:read"] },
});

const verticalPayload = {
  sub: "user-1",
  [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
    editor: { [ORG_A]: "Tenant A" },
    "shop:viewer": { [ORG_A]: "Tenant A" },
  },
};

describe("rolesFromJwt", () => {
  it("reads roles from project-scoped ZITADEL claim for the acting org", () => {
    const payload = {
      sub: "user-1",
      [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
        editor: { [ORG_A]: "Tenant A" },
      },
    };
    expect(rolesFromJwt(payload, { projectId: PROJECT_ID, actingOrgId: ORG_A })).toEqual([
      "editor",
    ]);
  });

  it("ignores unknown role keys", () => {
    const payload = {
      [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
        superuser: { [ORG_A]: "Tenant A" },
        editor: { [ORG_A]: "Tenant A" },
      },
    };
    expect(rolesFromJwt(payload, { projectId: PROJECT_ID, actingOrgId: ORG_A })).toEqual([
      "editor",
    ]);
  });

  it("expands permissions from jwt roles", () => {
    const payload = {
      [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
        editor: { [ORG_A]: "Tenant A" },
      },
    };
    const perms = permissionsFromJwt(payload, { projectId: PROJECT_ID, actingOrgId: ORG_A });
    expect(perms).toContain(PERMISSIONS.CONTENT_DRAFT_WRITE);
    expect(perms).not.toContain(PERMISSIONS.CONTENT_PUBLISH);
  });

  it("keeps only the acting org's grants when the same role is granted in two orgs", () => {
    const payload = {
      [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
        admin: { [ORG_A]: "Tenant A", [ORG_B]: "Tenant B" },
        editor: { [ORG_B]: "Tenant B" },
      },
    };

    expect(rolesFromJwt(payload, { projectId: PROJECT_ID, actingOrgId: ORG_A })).toEqual(["admin"]);
    expect(rolesFromJwt(payload, { projectId: PROJECT_ID, actingOrgId: ORG_B })).toEqual([
      "admin",
      "editor",
    ]);
  });

  it("teamRoleFromJwt returns admin or editor only", () => {
    expect(
      teamRoleFromJwt(
        {
          [zitadelProjectRolesClaimKey(PROJECT_ID)]: { admin: { [ORG_A]: "Tenant A" } },
        },
        { projectId: PROJECT_ID, actingOrgId: ORG_A },
      ),
    ).toBe("admin");
    expect(
      teamRoleFromJwt(
        {
          [zitadelProjectRolesClaimKey(PROJECT_ID)]: { customer: { [ORG_A]: "Tenant A" } },
        },
        { projectId: PROJECT_ID, actingOrgId: ORG_A },
      ),
    ).toBeNull();
  });
});

describe("vertical permissions from a token", () => {
  it("keeps a vertical role key out of the platform role list but reads it for the manifest seed", () => {
    // `rolesFromJwt` must keep describing staff roles only; the raw keys are what the seed reads.
    expect(rolesFromJwt(verticalPayload, { projectId: PROJECT_ID, actingOrgId: ORG_A })).toEqual([
      "editor",
    ]);
    expect(
      roleKeysFromTokenPayload(verticalPayload, {
        projectId: PROJECT_ID,
        actingOrgId: ORG_A,
      }).sort(),
    ).toEqual(["editor", "shop:viewer"]);
    expect(
      verticalPermissionsFromJwt(verticalPayload, { projectId: PROJECT_ID, actingOrgId: ORG_A }),
    ).toEqual(["shop:read"]);
    // A vertical key is never expanded into the core vocabulary.
    expect(
      permissionsFromJwt(verticalPayload, { projectId: PROJECT_ID, actingOrgId: ORG_A }),
    ).not.toContain("shop:read");
  });

  it("returns both vocabularies from the verified payload resolver", async () => {
    const context = await resolveAuthContextFromVerifiedPayload("token", verticalPayload, {
      projectId: PROJECT_ID,
      actingOrgId: ORG_A,
    });
    expect(context.permissions).toContain(PERMISSIONS.CONTENT_DRAFT_WRITE);
    expect(context.verticalPermissions).toEqual(["shop:read"]);
  });

  it("grants nothing for a role no manifest declares", () => {
    const payload = {
      [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
        "shop:unknown": { [ORG_A]: "Tenant A" },
      },
    };
    expect(
      verticalPermissionsFromJwt(payload, { projectId: PROJECT_ID, actingOrgId: ORG_A }),
    ).toEqual([]);
  });

  it("does not grant a vertical role from another org", () => {
    const payload = {
      [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
        "shop:viewer": { [ORG_A]: "Tenant A" },
      },
    };
    expect(
      verticalPermissionsFromJwt(payload, { projectId: PROJECT_ID, actingOrgId: ORG_B }),
    ).toEqual([]);
    expect(verticalRoleKeysFromJwt(payload, { projectId: PROJECT_ID, actingOrgId: ORG_B })).toEqual(
      [],
    );
  });

  it("does not consult userinfo for a token whose role claim has no grant in the acting org", async () => {
    const payload = {
      [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
        admin: { [ORG_A]: "Tenant A" },
      },
    };
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const roles = await resolveRolesFromTokenPayload("token", payload, {
        projectId: PROJECT_ID,
        actingOrgId: ORG_B,
        issuer: "https://issuer.test",
      });
      expect(roles).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not consult userinfo for a tenant token whose only claim is the platform project", async () => {
    const payload = {
      sub: "user-1",
      [zitadelProjectRolesClaimKey("platform-project")]: {
        platform_operator: { "platform-org": "Platform" },
      },
    };
    const fetchSpy = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const roles = await resolveRolesFromTokenPayload("token", payload, {
        projectId: PROJECT_ID,
        actingOrgId: ORG_A,
        issuer: "https://issuer.test",
      });
      expect(roles).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not consult userinfo for an identity token whose only claim is the platform project", async () => {
    const payload = {
      sub: "user-1",
      [zitadelProjectRolesClaimKey("platform-project")]: {
        platform_operator: { "platform-org": "Platform" },
      },
    };
    const fetchSpy = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const identity = await resolveIdentityFromTokenPayload("token", payload, {
        projectId: PROJECT_ID,
        issuer: "https://issuer.test",
      });
      expect(identity.roleGrants).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("still consults userinfo for a role-less service-account token", async () => {
    const fetchSpy = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({
        [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
          admin: { [ORG_A]: "Tenant A" },
        },
      }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const roles = await resolveRolesFromTokenPayload(
        "token",
        { sub: "sa-1" },
        {
          projectId: PROJECT_ID,
          actingOrgId: ORG_A,
          issuer: "https://issuer.test",
        },
      );
      expect(roles).toEqual(["admin"]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("/oidc/v1/userinfo");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("still consults userinfo for a role-less service-account identity token", async () => {
    const fetchSpy = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({
        [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
          admin: { [ORG_A]: "Tenant A" },
        },
      }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const identity = await resolveIdentityFromTokenPayload(
        "token",
        { sub: "sa-1" },
        {
          projectId: PROJECT_ID,
          issuer: "https://issuer.test",
        },
      );
      expect(identity.roleGrants).toEqual([{ roleKey: "admin", grantOrgIds: [ORG_A] }]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("/oidc/v1/userinfo");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("filters userinfo role grants by the acting org (org A vs org B)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
            admin: { [ORG_A]: "Tenant A" },
            editor: { [ORG_B]: "Tenant B" },
          },
        }),
      ),
    );
    try {
      expect(
        await rolesFromUserinfo("token", "https://issuer.test", {
          projectId: PROJECT_ID,
          actingOrgId: ORG_A,
        }),
      ).toEqual(["admin"]);
      expect(
        await rolesFromUserinfo("token", "https://issuer.test", {
          projectId: PROJECT_ID,
          actingOrgId: ORG_B,
        }),
      ).toEqual(["editor"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/**
 * D-001c — the keys a *carrier* (the edge assertion) has to hand the origin.
 *
 * The permission list above is not enough: the origin projects a vertical surface from the role key,
 * so the key itself must cross the boundary, and only when a registered manifest declares it. Since
 * D-005 the edge receives **grants** (role key + orgs) and filters them to the acting org itself.
 */
describe("declared vertical role keys from a verified payload", () => {
  it("returns a declared vertical role key and ignores an undeclared one", () => {
    const payload = {
      sub: "user-1",
      [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
        editor: { [ORG_A]: "Tenant A" },
        "shop:viewer": { [ORG_A]: "Tenant A" },
        // Same namespace, but no manifest declares this role: a typo or a stale grant.
        "shop:ghost": { [ORG_A]: "Tenant A" },
        // A vertical that is not deployed here at all.
        "warehouse:operator": { [ORG_A]: "Tenant A" },
      },
    };

    expect(verticalRoleKeysFromJwt(payload, { projectId: PROJECT_ID, actingOrgId: ORG_A })).toEqual(
      ["shop:viewer"],
    );
  });

  it("hands the edge the role grants with their orgs, so it can filter to the acting org", async () => {
    const identity = await resolveIdentityFromTokenPayload("token", verticalPayload, {
      projectId: PROJECT_ID,
    });

    // No standalone org claim: the org-keyed grant map supplies the home org.
    expect(identity.orgId).toBe(ORG_A);
    expect(identity.userId).toBe("user-1");
    expect(identity.roleGrants).toEqual([
      { roleKey: "editor", grantOrgIds: [ORG_A] },
      { roleKey: "shop:viewer", grantOrgIds: [ORG_A] },
    ]);
  });

  it("carries grants for two orgs rather than a pre-filtered role name list", async () => {
    const payload = {
      sub: "user-1",
      [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
        admin: { [ORG_A]: "Tenant A", [ORG_B]: "Tenant B" },
      },
    };
    const identity = await resolveIdentityFromTokenPayload("token", payload, {
      projectId: PROJECT_ID,
    });

    expect(identity.roleGrants).toEqual([{ roleKey: "admin", grantOrgIds: [ORG_A, ORG_B] }]);
  });

  it("returns no grants for a payload that carries no project-role claim", () => {
    const payload = { sub: "user-1" };
    return expect(
      resolveIdentityFromTokenPayload("token", payload, { projectId: PROJECT_ID }),
    ).resolves.toEqual({ orgId: "", userId: "user-1", roleGrants: [] });
  });

  it("does not read the cross-project aggregate claim, which is not trusted", () => {
    const payload = { "urn:zitadel:iam:org:projects:roles": { "shop:viewer": { [ORG_A]: "A" } } };

    expect(verticalRoleKeysFromJwt(payload, { projectId: PROJECT_ID, actingOrgId: ORG_A })).toEqual(
      [],
    );
  });
});
