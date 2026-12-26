import {
  PERMISSIONS,
  registerVerticalManifest,
  tokenCarriesAnyProjectRoleClaim,
} from "@noname/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  isPlatformOrg,
  permissionsForOriginGrantRoles,
  projectIdForActingOrg,
  resolveOriginRoleGrants,
} from "./role-grants";
import { clearProjectRolesCache } from "./service-authorizations";

registerVerticalManifest({
  id: "shop",
  permissions: [{ key: "shop:items_read", description: "read items" }],
  roles: { "shop:operator": ["shop:items_read"] },
});

beforeEach(() => {
  clearProjectRolesCache();
});

describe("projectIdForActingOrg", () => {
  const env = {
    PLATFORM_ORG_ID: "platform-org",
    ZITADEL_PLATFORM_PROJECT_ID: "platform-project",
  } as NodeJS.ProcessEnv;

  it("uses the platform project when acting for the platform org", () => {
    expect(projectIdForActingOrg("platform-org", "tenant-project", env)).toBe("platform-project");
  });

  it("uses the tenant project for a tenant org", () => {
    expect(projectIdForActingOrg("tenant-org", "tenant-project", env)).toBe("tenant-project");
  });

  it("fails closed when the platform org is configured without a platform project", () => {
    // Platform roles live on the platform project; falling back to the tenant project would
    // silently look for them there. Undefined lets the caller fail closed.
    expect(
      projectIdForActingOrg("platform-org", "tenant-project", {
        PLATFORM_ORG_ID: "platform-org",
      } as NodeJS.ProcessEnv),
    ).toBeUndefined();
  });

  it("uses the tenant project when the platform org is unset", () => {
    expect(projectIdForActingOrg("platform-org", "tenant-project", {} as NodeJS.ProcessEnv)).toBe(
      "tenant-project",
    );
  });

  it("returns undefined when neither project is known", () => {
    expect(projectIdForActingOrg("tenant-org", undefined, env)).toBeUndefined();
  });
});

describe("isPlatformOrg", () => {
  const env = {
    PLATFORM_ORG_ID: "platform-org",
    ZITADEL_PLATFORM_PROJECT_ID: "platform-project",
  } as NodeJS.ProcessEnv;

  it("is true only when the acting org matches the configured platform org", () => {
    expect(isPlatformOrg("platform-org", env)).toBe(true);
    expect(isPlatformOrg("tenant-org", env)).toBe(false);
    expect(isPlatformOrg(undefined, env)).toBe(false);
  });

  it("is false when the platform org is not configured", () => {
    expect(isPlatformOrg("platform-org", {} as NodeJS.ProcessEnv)).toBe(false);
  });
});

describe("tokenCarriesAnyProjectRoleClaim", () => {
  it("detects a project-role claim for a project other than the configured one", () => {
    expect(
      tokenCarriesAnyProjectRoleClaim({
        "urn:zitadel:iam:org:project:platform-project:roles": {
          platform_operator: { "platform-org": "Platform" },
        },
      }),
    ).toBe(true);
  });

  it("is false for a role-less token, an empty claim and the project-less aggregate", () => {
    expect(tokenCarriesAnyProjectRoleClaim({ sub: "sa-1" })).toBe(false);
    expect(
      tokenCarriesAnyProjectRoleClaim({
        "urn:zitadel:iam:org:project:tenant-project:roles": {},
      }),
    ).toBe(false);
    expect(
      tokenCarriesAnyProjectRoleClaim({
        "urn:zitadel:iam:org:project:roles": { admin: { "tenant-org": "Tenant" } },
      }),
    ).toBe(false);
  });
});

describe("resolveOriginRoleGrants (D-004)", () => {
  it("resolves a subject's roles for the acting org and project, through the shared cache", async () => {
    const list = vi.fn(async () => [{ user: { id: "sa-1" }, roles: [{ key: "eval_reader" }] }]);

    const roles = await resolveOriginRoleGrants(
      { listProjectAuthorizations: list },
      { orgId: "tenant-a", projectId: "tenant-project", subjectId: "sa-1" },
    );

    expect(roles).toEqual(["eval_reader"]);
    expect(list).toHaveBeenCalledWith("tenant-a", "tenant-project");

    // A second read for the same key is served from the shared project-roles cache.
    await resolveOriginRoleGrants(
      { listProjectAuthorizations: list },
      { orgId: "tenant-a", projectId: "tenant-project", subjectId: "sa-1" },
    );
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("does not answer for another subject or org", async () => {
    const list = vi.fn(async (orgId: string) => [
      { user: { id: "sa-1" }, roles: [{ key: orgId === "tenant-a" ? "eval_reader" : "editor" }] },
    ]);

    expect(
      await resolveOriginRoleGrants(
        { listProjectAuthorizations: list },
        { orgId: "tenant-a", projectId: "tenant-project", subjectId: "sa-1" },
      ),
    ).toEqual(["eval_reader"]);
    expect(
      await resolveOriginRoleGrants(
        { listProjectAuthorizations: list },
        { orgId: "tenant-b", projectId: "tenant-project", subjectId: "sa-1" },
      ),
    ).toEqual(["editor"]);
    expect(
      await resolveOriginRoleGrants(
        { listProjectAuthorizations: list },
        { orgId: "tenant-a", projectId: "tenant-project", subjectId: "sa-2" },
      ),
    ).toEqual([]);
  });

  it("propagates a lookup failure so the caller can fail closed", async () => {
    const list = vi.fn(async () => {
      throw new Error("zitadel unavailable");
    });

    await expect(
      resolveOriginRoleGrants(
        { listProjectAuthorizations: list },
        { orgId: "tenant-a", projectId: "tenant-project", subjectId: "sa-1" },
      ),
    ).rejects.toThrow(/unavailable/);
  });
});

describe("permissionsForOriginGrantRoles (D-004)", () => {
  it("expands service and vertical role families", () => {
    const expanded = permissionsForOriginGrantRoles(["eval_reader", "shop:operator"]);

    expect(expanded.permissions).toContain(PERMISSIONS.RUNTIME_READ);
    expect(expanded.verticalPermissions).toContain("shop:items_read");
  });

  it("does not expand a staff role from a server-side grant unless the caller asks", () => {
    expect(permissionsForOriginGrantRoles(["admin"]).permissions).toEqual([]);
    expect(permissionsForOriginGrantRoles(["admin"], { includeStaff: true }).permissions).toContain(
      PERMISSIONS.CONTENT_PUBLISH,
    );
  });
});
