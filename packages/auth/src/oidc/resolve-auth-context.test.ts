import { describe, expect, it } from "vitest";
import { roleKeysFromTokenPayload, zitadelProjectRolesClaimKey } from "../jwt/roles";
import { PERMISSIONS } from "../permissions";
import { registerVerticalManifest } from "../vertical-permissions";
import {
  permissionsFromJwt,
  resolveAuthContextFromVerifiedPayload,
  rolesFromJwt,
  teamRoleFromJwt,
  verticalPermissionsFromJwt,
} from "./resolve-auth-context";

const PROJECT_ID = "proj-123";

// The vertical a test payload carries: a role key that is NOT a platform role, and the bundle it grants.
registerVerticalManifest({
  id: "shop",
  permissions: [{ key: "shop:read", description: "read the shop panel" }],
  roles: { "shop:viewer": ["shop:read"] },
});

const verticalPayload = {
  sub: "user-1",
  [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
    editor: { orgId: "org-1" },
    "shop:viewer": { orgId: "org-1" },
  },
};

describe("rolesFromJwt", () => {
  it("reads roles from project-scoped ZITADEL claim", () => {
    const payload = {
      sub: "user-1",
      [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
        editor: { orgId: "org-1" },
      },
    };
    expect(rolesFromJwt(payload, { projectId: PROJECT_ID })).toEqual(["editor"]);
  });

  it("ignores unknown role keys", () => {
    const payload = {
      [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
        superuser: { orgId: "org-1" },
        editor: { orgId: "org-1" },
      },
    };
    expect(rolesFromJwt(payload, { projectId: PROJECT_ID })).toEqual(["editor"]);
  });

  it("expands permissions from jwt roles", () => {
    const payload = {
      [zitadelProjectRolesClaimKey(PROJECT_ID)]: {
        editor: { orgId: "org-1" },
      },
    };
    const perms = permissionsFromJwt(payload, { projectId: PROJECT_ID });
    expect(perms).toContain(PERMISSIONS.CONTENT_DRAFT_WRITE);
    expect(perms).not.toContain(PERMISSIONS.CONTENT_PUBLISH);
  });

  it("teamRoleFromJwt returns admin or editor only", () => {
    expect(
      teamRoleFromJwt(
        { [zitadelProjectRolesClaimKey(PROJECT_ID)]: { admin: {} } },
        { projectId: PROJECT_ID },
      ),
    ).toBe("admin");
    expect(
      teamRoleFromJwt(
        { [zitadelProjectRolesClaimKey(PROJECT_ID)]: { customer: {} } },
        { projectId: PROJECT_ID },
      ),
    ).toBeNull();
  });
});

describe("vertical permissions from a token", () => {
  it("keeps a vertical role key out of the platform role list but reads it for the manifest seed", () => {
    // `rolesFromJwt` must keep describing staff roles only; the raw keys are what the seed reads.
    expect(rolesFromJwt(verticalPayload, { projectId: PROJECT_ID })).toEqual(["editor"]);
    expect(roleKeysFromTokenPayload(verticalPayload, { projectId: PROJECT_ID }).sort()).toEqual([
      "editor",
      "shop:viewer",
    ]);
    expect(verticalPermissionsFromJwt(verticalPayload, { projectId: PROJECT_ID })).toEqual([
      "shop:read",
    ]);
    // A vertical key is never expanded into the core vocabulary.
    expect(permissionsFromJwt(verticalPayload, { projectId: PROJECT_ID })).not.toContain(
      "shop:read",
    );
  });

  it("returns both vocabularies from the verified payload resolver", async () => {
    const context = await resolveAuthContextFromVerifiedPayload("token", verticalPayload, {
      projectId: PROJECT_ID,
    });
    expect(context.permissions).toContain(PERMISSIONS.CONTENT_DRAFT_WRITE);
    expect(context.verticalPermissions).toEqual(["shop:read"]);
  });

  it("grants nothing for a role no manifest declares", () => {
    const payload = {
      [zitadelProjectRolesClaimKey(PROJECT_ID)]: { "shop:unknown": { orgId: "org-1" } },
    };
    expect(verticalPermissionsFromJwt(payload, { projectId: PROJECT_ID })).toEqual([]);
  });
});
