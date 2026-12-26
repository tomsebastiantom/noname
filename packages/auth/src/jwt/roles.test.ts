import { describe, expect, it } from "vitest";
import { canDraft, primaryRoleFromKeys } from "../permissions";
import {
  allowProjectIdFallbackFromEnv,
  type RoleLookupOptions,
  roleGrantsFromClaim,
  roleGrantsFromTokenPayload,
  roleKeysGrantedInOrg,
  rolesFromTokenPayload,
  tokenCarriesAnyProjectRoleClaim,
  tokenCarriesProjectRoleClaim,
  zitadelProjectRolesClaimKey,
} from "./roles";

const ORG_A = "org-a";
const ORG_B = "org-b";
const PLATFORM_ORG = "platform-org";

describe("roleGrantsFromClaim (ZITADEL org-keyed role map)", () => {
  it("returns each role with the organizations it was granted in", () => {
    const grants = roleGrantsFromClaim({
      admin: { "org-a": "Tenant A", "org-b": "Tenant B" },
      editor: { "org-b": "Tenant B" },
    });

    expect(grants).toEqual([
      { roleKey: "admin", grantOrgIds: ["org-a", "org-b"] },
      { roleKey: "editor", grantOrgIds: ["org-b"] },
    ]);
  });

  it("drops role entries whose value is not an org-keyed map", () => {
    expect(
      roleGrantsFromClaim({
        editor: "org-b",
        viewer: ["org-b"],
        analyst: null,
        publisher: 7,
      }),
    ).toEqual([]);
  });

  it("does not read the inflated { role: { orgId: ... } } fixture as a grant for the real org", () => {
    // The inner value is a map, so the parser keeps it — but its key is the literal "orgId", not
    // an organization id, so it can only match a phantom org named "orgId".
    const grants = roleGrantsFromClaim({ admin: { orgId: "org-a" } });
    expect(grants).toEqual([{ roleKey: "admin", grantOrgIds: ["orgId"] }]);
    const payload = {
      [zitadelProjectRolesClaimKey("proj-1")]: { admin: { orgId: "org-a" } },
    };
    expect(rolesFromTokenPayload(payload, { projectId: "proj-1", actingOrgId: "org-a" })).toEqual(
      [],
    );
  });

  it("drops a role whose grant map has no organization", () => {
    expect(roleGrantsFromClaim({ admin: {}, editor: { "": "blank" } })).toEqual([]);
  });

  it("drops a non-object claim entirely", () => {
    expect(roleGrantsFromClaim(["admin"])).toEqual([]);
    expect(roleGrantsFromClaim("admin")).toEqual([]);
    expect(roleGrantsFromClaim(null)).toEqual([]);
  });
});

describe("rolesFromTokenPayload", () => {
  it("reads editor role from the project claim for the acting org", () => {
    const payload = {
      [zitadelProjectRolesClaimKey("proj-1")]: { editor: { "org-1": "Org" } },
    };
    expect(rolesFromTokenPayload(payload, { projectId: "proj-1", actingOrgId: "org-1" })).toEqual([
      "editor",
    ]);
    expect(primaryRoleFromKeys(["editor"])).toBe("editor");
    expect(canDraft(["editor"])).toBe(true);
  });

  it("defaults to customer when no team roles", () => {
    expect(primaryRoleFromKeys([])).toBe("customer");
    expect(canDraft([])).toBe(false);
  });

  it("keeps only roles granted in the acting org when a role is granted in two orgs", () => {
    const payload = {
      [zitadelProjectRolesClaimKey("proj-1")]: {
        admin: { "org-a": "Tenant A", "org-b": "Tenant B" },
        editor: { "org-b": "Tenant B" },
      },
    };

    expect(rolesFromTokenPayload(payload, { projectId: "proj-1", actingOrgId: ORG_A })).toEqual([
      "admin",
    ]);
    expect(rolesFromTokenPayload(payload, { projectId: "proj-1", actingOrgId: ORG_B })).toEqual([
      "admin",
      "editor",
    ]);
    // A third org has no grant at all: no role is carried for it.
    expect(rolesFromTokenPayload(payload, { projectId: "proj-1", actingOrgId: "org-c" })).toEqual(
      [],
    );
  });

  it("treats a platform-org grant as valid only when acting for the platform org", () => {
    const payload = {
      [zitadelProjectRolesClaimKey("platform-project")]: {
        admin: { [PLATFORM_ORG]: "Platform" },
      },
    };

    expect(
      rolesFromTokenPayload(payload, { projectId: "platform-project", actingOrgId: PLATFORM_ORG }),
    ).toEqual(["admin"]);
    expect(
      rolesFromTokenPayload(payload, { projectId: "platform-project", actingOrgId: ORG_A }),
    ).toEqual([]);
  });

  it("fails closed when the acting org is absent or blank", () => {
    const payload = {
      [zitadelProjectRolesClaimKey("proj-1")]: { editor: { "org-1": "Org" } },
    };

    expect(rolesFromTokenPayload(payload, { projectId: "proj-1" } as RoleLookupOptions)).toEqual(
      [],
    );
    expect(rolesFromTokenPayload(payload, { projectId: "proj-1", actingOrgId: "  " })).toEqual([]);
  });

  it("does NOT fall back to another project's role claim by default", () => {
    // Regression: role NAMES are not namespaced per project, so accepting any
    // project claim let a role called `admin` in an unrelated project read as
    // the platform `admin`.
    const payload = {
      [zitadelProjectRolesClaimKey("new-proj")]: { admin: { "org-1": "Org" } },
    };
    expect(
      rolesFromTokenPayload(payload, { projectId: "stale-proj", actingOrgId: "org-1" }),
    ).toEqual([]);
  });

  it("falls back across project claims only when explicitly opted in", () => {
    const payload = {
      [zitadelProjectRolesClaimKey("new-proj")]: { admin: { "org-1": "Org" } },
    };
    expect(
      rolesFromTokenPayload(payload, {
        projectId: "stale-proj",
        actingOrgId: "org-1",
        allowProjectIdFallback: true,
      }),
    ).toEqual(["admin"]);
  });

  it("does not treat an unconfigured project as a wildcard — only the explicit fallback mode does", () => {
    // Reproduced bypass: projectId undefined + acting org platform-org used to scan every
    // project claim and grant admin from an unrelated project.
    const payload = {
      [zitadelProjectRolesClaimKey("unrelated-project")]: {
        admin: { [PLATFORM_ORG]: "Platform" },
      },
    };
    expect(rolesFromTokenPayload(payload, { actingOrgId: PLATFORM_ORG })).toEqual([]);
    expect(
      rolesFromTokenPayload(payload, {
        actingOrgId: PLATFORM_ORG,
        allowProjectIdFallback: true,
      }),
    ).toEqual(["admin"]);
  });

  it("never reads the aggregate projects-roles claim", () => {
    const payload = { "urn:zitadel:iam:org:projects:roles": ["admin"] };
    expect(rolesFromTokenPayload(payload, { projectId: "proj-1", actingOrgId: "org-1" })).toEqual(
      [],
    );
    expect(
      rolesFromTokenPayload(payload, {
        projectId: "proj-1",
        actingOrgId: "org-1",
        allowProjectIdFallback: true,
      }),
    ).toEqual([]);
  });

  it("never reads the project-less aggregate project roles claim in fallback scans", () => {
    // `urn:zitadel:iam:org:project:roles` (no project id) is the project-less aggregate, not a
    // project-scoped claim; the platform-project-unset fix made this scan reachable.
    const payload = {
      "urn:zitadel:iam:org:project:roles": { admin: { [PLATFORM_ORG]: "Platform" } },
    };
    expect(rolesFromTokenPayload(payload, { actingOrgId: PLATFORM_ORG })).toEqual([]);
    expect(
      rolesFromTokenPayload(payload, {
        actingOrgId: PLATFORM_ORG,
        allowProjectIdFallback: true,
      }),
    ).toEqual([]);
  });
});

describe("tokenCarriesProjectRoleClaim", () => {
  it("reports a trusted project-role claim even when its grants are for another org", () => {
    const payload = {
      [zitadelProjectRolesClaimKey("proj-1")]: { admin: { [ORG_A]: "Tenant A" } },
    };

    expect(tokenCarriesProjectRoleClaim(payload, { projectId: "proj-1" })).toBe(true);
  });

  it("reports no claim for an absent, null, or empty map", () => {
    expect(tokenCarriesProjectRoleClaim({}, { projectId: "proj-1" })).toBe(false);
    expect(
      tokenCarriesProjectRoleClaim(
        { [zitadelProjectRolesClaimKey("proj-1")]: null },
        { projectId: "proj-1" },
      ),
    ).toBe(false);
    expect(
      tokenCarriesProjectRoleClaim(
        { [zitadelProjectRolesClaimKey("proj-1")]: {} },
        { projectId: "proj-1" },
      ),
    ).toBe(false);
  });

  it("treats a malformed non-empty claim as carried so the caller fails closed instead of looking up", () => {
    expect(
      tokenCarriesProjectRoleClaim(
        { [zitadelProjectRolesClaimKey("proj-1")]: "admin" },
        { projectId: "proj-1" },
      ),
    ).toBe(true);
    expect(
      tokenCarriesProjectRoleClaim(
        { [zitadelProjectRolesClaimKey("proj-1")]: ["admin"] },
        { projectId: "proj-1" },
      ),
    ).toBe(true);
  });

  it("does not count the aggregate projects-roles claim", () => {
    expect(
      tokenCarriesProjectRoleClaim(
        { "urn:zitadel:iam:org:projects:roles": { admin: { [ORG_A]: "Tenant A" } } },
        { projectId: "proj-1" },
      ),
    ).toBe(false);
    expect(
      tokenCarriesProjectRoleClaim(
        { "urn:zitadel:iam:org:project:roles": { admin: { [ORG_A]: "Tenant A" } } },
        { allowProjectIdFallback: true },
      ),
    ).toBe(false);
  });

  it("does not count any claim without a configured project, unless fallback is explicit", () => {
    const payload = {
      [zitadelProjectRolesClaimKey("unrelated-project")]: {
        admin: { [PLATFORM_ORG]: "Platform" },
      },
    };
    expect(tokenCarriesProjectRoleClaim(payload)).toBe(false);
    expect(tokenCarriesProjectRoleClaim(payload, { allowProjectIdFallback: true })).toBe(true);
  });
});

describe("tokenCarriesAnyProjectRoleClaim", () => {
  it("detects a project-role claim for a project other than the configured one", () => {
    expect(
      tokenCarriesAnyProjectRoleClaim({
        [zitadelProjectRolesClaimKey("platform-project")]: {
          platform_operator: { [PLATFORM_ORG]: "Platform" },
        },
      }),
    ).toBe(true);
  });

  it("is false for a role-less token, an empty claim and the project-less aggregate", () => {
    expect(tokenCarriesAnyProjectRoleClaim({ sub: "sa-1" })).toBe(false);
    expect(
      tokenCarriesAnyProjectRoleClaim({
        [zitadelProjectRolesClaimKey("tenant-project")]: {},
      }),
    ).toBe(false);
    expect(
      tokenCarriesAnyProjectRoleClaim({
        "urn:zitadel:iam:org:project:roles": { admin: { [ORG_A]: "Tenant A" } },
      }),
    ).toBe(false);
  });
});

describe("role grants for the assertion boundary", () => {
  it("returns grants (role key + orgs) and filters them by the acting org", () => {
    const payload = {
      [zitadelProjectRolesClaimKey("proj-1")]: {
        admin: { [ORG_A]: "Tenant A" },
        "commerce:operator": { [ORG_A]: "Tenant A", [ORG_B]: "Tenant B" },
      },
    };
    const grants = roleGrantsFromTokenPayload(payload, { projectId: "proj-1" });

    expect(grants).toEqual([
      { roleKey: "admin", grantOrgIds: [ORG_A] },
      { roleKey: "commerce:operator", grantOrgIds: [ORG_A, ORG_B] },
    ]);
    expect(roleKeysGrantedInOrg(grants, ORG_A)).toEqual(["admin", "commerce:operator"]);
    expect(roleKeysGrantedInOrg(grants, ORG_B)).toEqual(["commerce:operator"]);
    expect(roleKeysGrantedInOrg(grants, "org-c")).toEqual([]);
  });

  it("drops a malformed grant map before it can become an assertion role", () => {
    const payload = {
      [zitadelProjectRolesClaimKey("proj-1")]: {
        admin: "org-a",
        "commerce:operator": ["org-a"],
      },
    };
    expect(roleGrantsFromTokenPayload(payload, { projectId: "proj-1" })).toEqual([]);
  });
});

describe("allowProjectIdFallbackFromEnv", () => {
  it("is off unless the flag is exactly 'true'", () => {
    expect(allowProjectIdFallbackFromEnv({})).toBe(false);
    expect(allowProjectIdFallbackFromEnv({ ZITADEL_ALLOW_PROJECT_ID_FALLBACK: "1" })).toBe(false);
    expect(allowProjectIdFallbackFromEnv({ ZITADEL_ALLOW_PROJECT_ID_FALLBACK: "true" })).toBe(true);
  });

  it("cannot be enabled in production, even with the flag set", () => {
    expect(
      allowProjectIdFallbackFromEnv({
        NODE_ENV: "production",
        ZITADEL_ALLOW_PROJECT_ID_FALLBACK: "true",
      }),
    ).toBe(false);
  });
});
