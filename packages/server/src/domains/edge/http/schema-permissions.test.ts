import { PERMISSIONS, registerVerticalManifest } from "@noname/auth";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearProjectRolesCache } from "../../../kernel/auth/service-authorizations";
import { ASSERTED_IDENTITY_KEY } from "../../../platform/edge-assertion";
import { requireAuthenticatedUser } from "../../auth/http/middleware";
import { permissionsForAssertedRoles, resolveSchemaPermissions } from "./schema-permissions";

vi.mock("../../auth/http/middleware", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/http/middleware")>();
  return { ...actual, requireAuthenticatedUser: vi.fn() };
});

const ORG_A = "org-a";
const ORG_B = "org-b";
const TENANT_PROJECT = "tenant-project";
const PLATFORM_ORG = "platform-org";
const PLATFORM_PROJECT = "platform-project";

/**
 * The edge asserts role keys. A staff role (`admin`) and a service role live in two different
 * tables, and since D-004 only the edge-assertable families (staff + declared vertical) are expanded
 * from the assertion; service grants are resolved at the origin.
 */
describe("permissionsForAssertedRoles", () => {
  it("expands a staff role asserted by the edge", () => {
    const permissions = permissionsForAssertedRoles(["admin"]);
    expect(permissions).toContain(PERMISSIONS.CONTENT_DRAFT_WRITE);
    expect(permissions).toContain(PERMISSIONS.CONTENT_PUBLISH);
  });

  it("expands a read-only staff role without granting writes", () => {
    const permissions = permissionsForAssertedRoles(["analyst"]);
    expect(permissions).toContain(PERMISSIONS.ANALYTICS_VIEW);
    expect(permissions).not.toContain(PERMISSIONS.CONTENT_DRAFT_WRITE);
  });

  it("does not expand a service role asserted by the edge (D-004)", () => {
    // The edge never asserts a service grant; a service key on the wire must be inert until the
    // origin resolves the subject's ZITADEL grant. Expanding it here would be a second authority.
    expect(permissionsForAssertedRoles(["platform_operator"])).toEqual([]);
    expect(permissionsForAssertedRoles(["eval_reader"])).toEqual([]);
  });

  it("ignores unknown role keys", () => {
    expect(permissionsForAssertedRoles(["not-a-role"])).toEqual([]);
  });
});

describe("permissionsForAssertedRoles (vertical family)", () => {
  registerVerticalManifest({
    id: "shop",
    permissions: [{ key: "shop:orders_view", description: "read orders" }],
    roles: { "shop:operator": ["shop:orders_view"] },
  });

  it("keeps a vertical role's permission when the edge asserts it", () => {
    // The admin shell's `orders` nav and OrdersAdmin panel are declared against the vertical key. An asserted
    // `shop:operator` that expands only kernel roles projects the whole panel away for an authorized admin.
    const permissions = permissionsForAssertedRoles(["admin", "shop:operator"]);
    expect(permissions).toContain(PERMISSIONS.CONTENT_DRAFT_WRITE);
    expect(permissions).toContain("shop:orders_view");
  });

  it("does not invent a vertical permission without the role", () => {
    expect(permissionsForAssertedRoles(["admin"])).not.toContain("shop:orders_view");
  });
});

function authorizationsReturning(
  rows: Array<{ user?: { id?: string }; roles?: { key?: string }[] }>,
) {
  return { listProjectAuthorizations: vi.fn(async () => rows) };
}

function asserting(org: string | null, roles: string[], sub = "subject-1") {
  return {
    v: 2,
    iss: "edge",
    aud: "api",
    org,
    sub,
    roles,
    sid: null,
    iat: 0,
    exp: 0,
    jti: "jti-1",
  };
}

async function resolveFor(
  orgId: string,
  authorizations: ReturnType<typeof authorizationsReturning>,
  assertion?: ReturnType<typeof asserting>,
): Promise<ReadonlySet<string>> {
  let result: ReadonlySet<string> = new Set<string>();
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", orgId);
    if (assertion) c.set(ASSERTED_IDENTITY_KEY, assertion);
    await next();
  });
  app.get("/", async (c) => {
    result = await resolveSchemaPermissions(c, orgId, authorizations);
    return c.json({ ok: true });
  });
  await app.request("/");
  return result;
}

describe("resolveSchemaPermissions — acting-org and service grants", () => {
  const previous = {
    platformOrg: process.env.PLATFORM_ORG_ID,
    platformProject: process.env.ZITADEL_PLATFORM_PROJECT_ID,
    tenantProject: process.env.ZITADEL_PROJECT_ID,
  };

  beforeEach(() => {
    process.env.ZITADEL_PROJECT_ID = TENANT_PROJECT;
    delete process.env.PLATFORM_ORG_ID;
    delete process.env.ZITADEL_PLATFORM_PROJECT_ID;
    clearProjectRolesCache();
    vi.mocked(requireAuthenticatedUser).mockReset();
  });

  afterEach(() => {
    if (previous.platformOrg === undefined) delete process.env.PLATFORM_ORG_ID;
    else process.env.PLATFORM_ORG_ID = previous.platformOrg;
    if (previous.platformProject === undefined) delete process.env.ZITADEL_PLATFORM_PROJECT_ID;
    else process.env.ZITADEL_PLATFORM_PROJECT_ID = previous.platformProject;
    if (previous.tenantProject === undefined) delete process.env.ZITADEL_PROJECT_ID;
    else process.env.ZITADEL_PROJECT_ID = previous.tenantProject;
  });

  it("fails closed when the assertion was minted for another org (D-005)", async () => {
    const authorizations = authorizationsReturning([]);

    const permissions = await resolveFor(ORG_B, authorizations, asserting(ORG_A, ["admin"]));

    // Parent: the assertion org was ignored, so `admin` (granted for org A) projected for org B.
    expect(permissions.size).toBe(0);
    expect(authorizations.listProjectAuthorizations).not.toHaveBeenCalled();
  });

  it("does not expand a token's org-A admin grant for an org-B schema read (D-005)", async () => {
    vi.mocked(requireAuthenticatedUser).mockResolvedValueOnce({
      userId: "user-admin",
      userToken: "token",
      payload: {
        sub: "user-admin",
        [zitadelProjectRolesClaimKeyForTest()]: { admin: { [ORG_A]: "Tenant A" } },
      },
    });
    const authorizations = authorizationsReturning([]);

    const permissions = await resolveFor(ORG_B, authorizations);

    // Parent: the claim reader ignored the grant org, so org B received org A's admin.
    expect(permissions.size).toBe(0);
    // The token carries a role claim; it is not a role-less service account, so no live grant read.
    expect(authorizations.listProjectAuthorizations).not.toHaveBeenCalled();
  });

  it("does not trigger a tenant grant lookup for a token whose only role claim is another project", async () => {
    vi.mocked(requireAuthenticatedUser).mockResolvedValueOnce({
      userId: "platform-operator",
      userToken: "token",
      payload: {
        sub: "platform-operator",
        [`urn:zitadel:iam:org:project:${PLATFORM_PROJECT}:roles`]: {
          platform_operator: { [PLATFORM_ORG]: "Platform" },
        },
      },
    });
    const authorizations = authorizationsReturning([
      { user: { id: "platform-operator" }, roles: [{ key: "eval_reader" }] },
    ]);

    const permissions = await resolveFor(ORG_A, authorizations);

    // A platform-project claim is a role claim for the no-live-read rule; it is not a tenant grant.
    expect(permissions.size).toBe(0);
    expect(authorizations.listProjectAuthorizations).not.toHaveBeenCalled();
  });

  it("does not read an unrelated project's claim when the platform project is unconfigured (P2)", async () => {
    process.env.PLATFORM_ORG_ID = PLATFORM_ORG;
    delete process.env.ZITADEL_PLATFORM_PROJECT_ID;
    vi.mocked(requireAuthenticatedUser).mockResolvedValueOnce({
      userId: "platform-admin",
      userToken: "token",
      payload: {
        sub: "platform-admin",
        "urn:zitadel:iam:org:project:unrelated-project:roles": {
          admin: { [PLATFORM_ORG]: "Platform" },
        },
      },
    });
    const authorizations = authorizationsReturning([]);

    const permissions = await resolveFor(PLATFORM_ORG, authorizations);

    // projectId is undefined -> no project-scoped claim may be scanned and no grant lookup runs.
    expect(permissions.size).toBe(0);
    expect(authorizations.listProjectAuthorizations).not.toHaveBeenCalled();
  });

  it("resolves a role-less token subject's tenant eval_reader grant at the origin (D-004)", async () => {
    vi.mocked(requireAuthenticatedUser).mockResolvedValueOnce({
      userId: "service-1",
      userToken: "token",
      payload: { sub: "service-1" },
    });
    const authorizations = authorizationsReturning([
      { user: { id: "service-1" }, roles: [{ key: "eval_reader" }] },
    ]);

    const permissions = await resolveFor(ORG_A, authorizations);

    expect(permissions.has(PERMISSIONS.RUNTIME_READ)).toBe(true);
    expect(authorizations.listProjectAuthorizations).toHaveBeenCalledWith(ORG_A, TENANT_PROJECT);
  });

  it("resolves a role-less asserted subject's tenant eval_reader grant at the origin (D-004)", async () => {
    const authorizations = authorizationsReturning([
      { user: { id: "service-1" }, roles: [{ key: "eval_reader" }] },
    ]);

    const permissions = await resolveFor(ORG_A, authorizations, asserting(ORG_A, [], "service-1"));

    // Parent: the asserted path looked up ZITADEL only for the platform org, so a tenant service
    // account resolved nowhere and got an empty projection.
    expect(permissions.has(PERMISSIONS.RUNTIME_READ)).toBe(true);
    expect(authorizations.listProjectAuthorizations).toHaveBeenCalledWith(ORG_A, TENANT_PROJECT);
  });

  it("ignores a service key on the assertion until the origin grant read confirms a role (D-004)", async () => {
    const authorizations = {
      listProjectAuthorizations: vi.fn(async () => {
        throw new Error("zitadel unavailable");
      }),
    };

    const permissions = await resolveFor(
      ORG_A,
      authorizations,
      asserting(ORG_A, ["eval_reader"], "service-1"),
    );

    // Parent: `eval_reader` was expanded straight from the asserted key into runtime:read.
    expect(permissions.size).toBe(0);
  });

  it("fails closed for a role-less subject when the grant lookup fails (D-004)", async () => {
    const authorizations = {
      listProjectAuthorizations: vi.fn(async () => {
        throw new Error("zitadel unavailable");
      }),
    };

    const permissions = await resolveFor(ORG_A, authorizations, asserting(ORG_A, [], "service-1"));

    expect(permissions.size).toBe(0);
  });

  it("keeps the platform-org path resolving platform_project service roles (D-004)", async () => {
    process.env.PLATFORM_ORG_ID = PLATFORM_ORG;
    process.env.ZITADEL_PLATFORM_PROJECT_ID = PLATFORM_PROJECT;
    const authorizations = authorizationsReturning([
      { user: { id: "operator-1" }, roles: [{ key: "platform_operator" }] },
    ]);

    const permissions = await resolveFor(
      PLATFORM_ORG,
      authorizations,
      asserting(PLATFORM_ORG, [], "operator-1"),
    );

    // Unchanged: the platform org still resolves its operator's roles from the platform project.
    expect(permissions.has(PERMISSIONS.RELEASES_PLATFORM_WRITE)).toBe(true);
    expect(authorizations.listProjectAuthorizations).toHaveBeenCalledWith(
      PLATFORM_ORG,
      PLATFORM_PROJECT,
    );
  });

  it("does not expand staff roles from origin grants for the platform org", async () => {
    process.env.PLATFORM_ORG_ID = PLATFORM_ORG;
    process.env.ZITADEL_PLATFORM_PROJECT_ID = PLATFORM_PROJECT;
    vi.mocked(requireAuthenticatedUser).mockResolvedValueOnce({
      userId: "operator-1",
      userToken: "token",
      payload: {
        sub: "operator-1",
        [`urn:zitadel:iam:org:project:${PLATFORM_PROJECT}:roles`]: {
          platform_operator: { [PLATFORM_ORG]: "Platform" },
        },
      },
    });
    const authorizations = authorizationsReturning([
      { user: { id: "operator-1" }, roles: [{ key: "admin" }, { key: "platform_operator" }] },
    ]);

    const permissions = await resolveFor(PLATFORM_ORG, authorizations);

    // Origin expansion adds service + vertical grants; staff roles come from the token/assertion.
    expect(permissions.has(PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE)).toBe(true);
    expect(permissions.has(PERMISSIONS.CONTENT_DRAFT_WRITE)).toBe(false);
    expect(permissions.has(PERMISSIONS.CONTENT_PUBLISH)).toBe(false);
  });
});

function zitadelProjectRolesClaimKeyForTest(): string {
  return `urn:zitadel:iam:org:project:${TENANT_PROJECT}:roles`;
}
