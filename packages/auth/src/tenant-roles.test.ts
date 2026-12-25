import { describe, expect, it } from "vitest";
import { PLATFORM_ROLES, SERVICE_ROLE_PERMISSIONS } from "./permissions";
import {
  FIRST_ADMIN_ROLE_KEYS,
  PLATFORM_ONLY_PROJECT_ROLE_KEYS,
  TENANT_SERVICE_ROLE_KEYS,
  tenantProjectRoleKeys,
  tenantProjectRoleSpec,
} from "./tenant-roles";

/**
 * `tenantProjectRoleKeys` is the one rule for which project roles belong in a tenant grant (B1/D3).
 *
 * The concrete catalog is asserted against the real vertical manifests in
 * `packages/server/src/domains/tenant-registry/provisioning/tenant-project-role-catalog.guard.test.ts`
 * (this package cannot import `@noname/verticals` without a package cycle). These tests pin the pure merge
 * itself and the role classification so a new service role cannot silently fall outside every list.
 */
describe("tenantProjectRoleKeys", () => {
  it("merges PLATFORM_ROLES + the supplied vertical keys + eval_reader in a deterministic order", () => {
    const keys = tenantProjectRoleKeys(["commerce:viewer", "commerce:operator"]);

    expect(keys).toEqual([
      ...PLATFORM_ROLES,
      "commerce:viewer",
      "commerce:operator",
      "eval_reader",
    ]);
  });

  it("deduplicates keys a caller repeats, including platform roles", () => {
    const keys = tenantProjectRoleKeys([
      "admin",
      "commerce:viewer",
      "commerce:viewer",
      "eval_reader",
    ]);

    expect(keys).toEqual([...PLATFORM_ROLES, "commerce:viewer", "eval_reader"]);
  });

  it("never includes a platform-only role, even if one is passed as a vertical key", () => {
    const keys = tenantProjectRoleKeys(["commerce:viewer", "platform_operator", "eval_operator"]);

    expect(keys).not.toContain("platform_operator");
    expect(keys).not.toContain("eval_operator");
    expect(keys).toContain("eval_reader");
  });

  it("is empty-vertical safe: the catalog still carries platform roles and eval_reader", () => {
    expect(tenantProjectRoleKeys([])).toEqual([...PLATFORM_ROLES, "eval_reader"]);
  });
});

describe("tenant role constants", () => {
  it("classifies every service role on the platform project as tenant-grantable or platform-only", () => {
    // A new SERVICE_ROLE_PERMISSIONS key must be placed deliberately: tenant-grantable or platform-only.
    // Falling outside both lists would be a silent omission from the tenant catalog.
    expect([...TENANT_SERVICE_ROLE_KEYS, ...PLATFORM_ONLY_PROJECT_ROLE_KEYS].sort()).toEqual(
      Object.keys(SERVICE_ROLE_PERMISSIONS).sort(),
    );
  });

  it("keeps platform-only roles out of PLATFORM_ROLES and the tenant catalog", () => {
    const catalog = tenantProjectRoleKeys(["commerce:viewer", "commerce:operator"]);
    for (const key of PLATFORM_ONLY_PROJECT_ROLE_KEYS) {
      expect(PLATFORM_ROLES as readonly string[]).not.toContain(key);
      expect(catalog).not.toContain(key);
    }
  });

  it("gives the first admin admin + the commerce operator bundle, and every first-admin role is grantable", () => {
    // Matches DEMO_ADMIN_ROLE_KEYS (RFC D4): the demo admin already holds admin + commerce:operator.
    expect(FIRST_ADMIN_ROLE_KEYS).toEqual(["admin", "commerce:operator"]);
    const catalog = tenantProjectRoleKeys(["commerce:viewer", "commerce:operator"]);
    for (const key of FIRST_ADMIN_ROLE_KEYS) {
      expect(catalog).toContain(key);
    }
  });
});

describe("tenantProjectRoleSpec", () => {
  it("derives one display name and group for platform, vertical and service roles", () => {
    expect(tenantProjectRoleSpec("admin")).toEqual({
      roleKey: "admin",
      displayName: "Admin",
      group: "Team",
    });
    expect(tenantProjectRoleSpec("access_manager")).toEqual({
      roleKey: "access_manager",
      displayName: "Access manager",
      group: "Team",
    });
    expect(tenantProjectRoleSpec("customer")).toEqual({
      roleKey: "customer",
      displayName: "Customer",
      group: "Shopper",
    });
    expect(tenantProjectRoleSpec("commerce:viewer")).toEqual({
      roleKey: "commerce:viewer",
      displayName: "Commerce viewer",
      group: "Commerce",
    });
    expect(tenantProjectRoleSpec("eval_reader")).toEqual({
      roleKey: "eval_reader",
      displayName: "Eval reader",
      group: "Service",
    });
  });

  it("groups a future vertical by its key prefix instead of falling into Team", () => {
    expect(tenantProjectRoleSpec("loyalty:viewer")).toEqual({
      roleKey: "loyalty:viewer",
      displayName: "Loyalty viewer",
      group: "Loyalty",
    });
  });
});
