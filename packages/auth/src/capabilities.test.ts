import { describe, expect, it } from "vitest";
import {
  ACTION_PERMISSIONS,
  ADMIN_ROUTE_PERMISSIONS,
  COMPONENT_PERMISSIONS,
  matchesPermissionRule,
  type PermissionRule,
  STAFF_PERMISSION_ANY,
} from "./capabilities";
import { PERMISSIONS, type PermissionKey } from "./permissions";

const granted = (...permissions: PermissionKey[]) => new Set<string>(permissions);

function everyRule(): PermissionRule[] {
  return [
    ...Object.values(COMPONENT_PERMISSIONS),
    ...Object.values(ADMIN_ROUTE_PERMISSIONS),
    ...Object.values(ACTION_PERMISSIONS),
  ];
}

describe("matchesPermissionRule", () => {
  it("treats a missing rule and an empty rule as public", () => {
    expect(matchesPermissionRule(undefined, granted())).toBe(true);
    expect(matchesPermissionRule({}, granted())).toBe(true);
  });

  it("requires every permission for `all`", () => {
    const rule: PermissionRule = { all: [PERMISSIONS.AUTH_MANAGE, PERMISSIONS.SCOPE_MANAGE] };
    expect(matchesPermissionRule(rule, granted(PERMISSIONS.AUTH_MANAGE))).toBe(false);
    expect(
      matchesPermissionRule(rule, granted(PERMISSIONS.AUTH_MANAGE, PERMISSIONS.SCOPE_MANAGE)),
    ).toBe(true);
  });

  it("requires at least one permission for `any`", () => {
    const rule: PermissionRule = { any: [PERMISSIONS.AUTH_MANAGE, PERMISSIONS.SCOPE_MANAGE] };
    expect(matchesPermissionRule(rule, granted())).toBe(false);
    expect(matchesPermissionRule(rule, granted(PERMISSIONS.SCOPE_MANAGE))).toBe(true);
  });

  it("applies `all` and `any` together", () => {
    const rule: PermissionRule = {
      all: [PERMISSIONS.AUTH_MANAGE],
      any: [PERMISSIONS.SCOPE_MANAGE, PERMISSIONS.TENANT_MANAGE],
    };
    expect(matchesPermissionRule(rule, granted(PERMISSIONS.AUTH_MANAGE))).toBe(false);
    expect(
      matchesPermissionRule(rule, granted(PERMISSIONS.AUTH_MANAGE, PERMISSIONS.TENANT_MANAGE)),
    ).toBe(true);
  });
});

describe("capability tables", () => {
  const known = new Set<string>(Object.values(PERMISSIONS));

  it("only references permission keys that exist", () => {
    for (const rule of everyRule()) {
      for (const permission of [...(rule.all ?? []), ...(rule.any ?? [])]) {
        expect(known.has(permission)).toBe(true);
      }
    }
  });

  it("gates the platform console on the platform permission, not a staff role name", () => {
    expect(COMPONENT_PERMISSIONS.PlatformTenantsAdmin).toEqual({
      all: [PERMISSIONS.RELEASES_PLATFORM_READ],
    });
    expect(COMPONENT_PERMISSIONS.SchedulesAdmin).toEqual({
      all: [PERMISSIONS.RELEASES_PLATFORM_READ],
    });
    expect(ADMIN_ROUTE_PERMISSIONS.platform).toEqual({
      all: [PERMISSIONS.RELEASES_PLATFORM_READ],
    });
  });

  it("classifies every admin nav id the seeds use", () => {
    const seededNavIds = [
      "home",
      "pages",
      "content",
      "layout",
      "orders",
      "auth",
      "integrations",
      "users",
      "scope",
      "login",
      "agents",
      "audiences",
      "analytics",
      "flags",
      "replay",
      "traces",
      "platform",
      "security",
    ];
    for (const id of seededNavIds) expect(ADMIN_ROUTE_PERMISSIONS[id]).toBeDefined();
  });

  it("derives the staff-wide rule from role bundles, so it cannot drift", () => {
    expect(STAFF_PERMISSION_ANY.length).toBeGreaterThan(0);
    expect(STAFF_PERMISSION_ANY).toContain(PERMISSIONS.LAYOUT_DRAFT_WRITE);
    expect(STAFF_PERMISSION_ANY).toContain(PERMISSIONS.ANALYTICS_VIEW);
    // A storefront-only customer must not satisfy the admin home rule.
    expect(STAFF_PERMISSION_ANY).not.toContain(PERMISSIONS.STOREFRONT_VIEW);
    expect(
      matchesPermissionRule({ any: STAFF_PERMISSION_ANY }, granted(PERMISSIONS.STOREFRONT_VIEW)),
    ).toBe(false);
  });
});
