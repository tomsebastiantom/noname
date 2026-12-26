import { describe, expect, it } from "vitest";
import {
  ACTION_PERMISSIONS,
  ADMIN_ROUTE_PERMISSIONS,
  assertCapabilityPermissionReferences,
  COMPONENT_PERMISSIONS,
  matchesPermissionRule,
  type PermissionRule,
  STAFF_PERMISSION_ANY,
  verticalPermissionReferences,
} from "./capabilities";
import {
  expandPermissions,
  PERMISSIONS,
  type PermissionKey,
  permissionsForServiceRoles,
  STAFF_ROLES,
} from "./permissions";

const granted = (...permissions: PermissionKey[]) => new Set<string>(permissions);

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
  it("leaves vertical-owned surfaces to extension panel declarations", () => {
    // Extension panels declare their own component/route rules and boot checks those; the platform table
    // must not keep a second copy of a vertical's permission name.
    expect(verticalPermissionReferences()).toEqual([]);
  });

  it("accepts the platform tables once no vertical-owned name is referenced", () => {
    expect(() => assertCapabilityPermissionReferences()).not.toThrow();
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

  it("classifies forms exactly like the FormsAdmin panel it opens", () => {
    // A nav item that opens a panel must not be a weaker gate than the panel: unlisted ids are public, which showed
    // Forms to every role including a storefront-only customer (ADMIN-ACCESS §2.5).
    expect(ADMIN_ROUTE_PERMISSIONS.forms).toBeDefined();
    expect(ADMIN_ROUTE_PERMISSIONS.forms).toEqual(COMPONENT_PERMISSIONS.FormsAdmin);
    expect(ADMIN_ROUTE_PERMISSIONS.forms).toEqual({ all: [PERMISSIONS.CONTENT_DRAFT_WRITE] });
  });

  it("keeps forms for a drafter and withholds it from a storefront-only customer", () => {
    const editor = new Set<string>(expandPermissions(["editor"]));
    const customer = new Set<string>(expandPermissions(["customer"]));

    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.forms, editor)).toBe(true);
    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.forms, customer)).toBe(false);
  });

  it("opens the workflow surface to workflows:draft or runtime:read — not runtime:define alone", () => {
    // The route and both components use the same rule as the server's `definition-reader`: a drafter (`workflows:draft`)
    // or a reader (`runtime:read`) may open, and publish remains a separate `runtime:define` capability. Editor/publisher
    // hold neither (P1), and a runtime:define-only session is not admitted by the read gate (it could publish but not
    // open the list); a customer gets nothing.
    const rules = [
      ADMIN_ROUTE_PERMISSIONS.workflows,
      COMPONENT_PERMISSIONS.WorkflowsAdmin,
      COMPONENT_PERMISSIONS.WorkflowEditorAdmin,
    ];
    expect(ADMIN_ROUTE_PERMISSIONS.workflows).toEqual({
      any: [PERMISSIONS.WORKFLOWS_DRAFT, PERMISSIONS.RUNTIME_READ],
    });
    expect(COMPONENT_PERMISSIONS.WorkflowsAdmin).toEqual(ADMIN_ROUTE_PERMISSIONS.workflows);
    expect(COMPONENT_PERMISSIONS.WorkflowEditorAdmin).toEqual(ADMIN_ROUTE_PERMISSIONS.workflows);
    const draftOnly = new Set<string>([PERMISSIONS.WORKFLOWS_DRAFT]);
    const readOnly = new Set<string>([PERMISSIONS.RUNTIME_READ]);
    const defineOnly = new Set<string>([PERMISSIONS.RUNTIME_DEFINE]);
    const editor = new Set<string>(expandPermissions(["editor"]));
    const admin = new Set<string>(expandPermissions(["admin"]));
    const customer = new Set<string>(expandPermissions(["customer"]));
    expect(editor.has(PERMISSIONS.WORKFLOWS_DRAFT)).toBe(false);
    expect(admin.has(PERMISSIONS.WORKFLOWS_DRAFT)).toBe(true);
    expect(admin.has(PERMISSIONS.RUNTIME_DEFINE)).toBe(true);
    for (const rule of rules) {
      expect(matchesPermissionRule(rule, draftOnly)).toBe(true);
      expect(matchesPermissionRule(rule, readOnly)).toBe(true);
      expect(matchesPermissionRule(rule, defineOnly)).toBe(false);
      expect(matchesPermissionRule(rule, editor)).toBe(false);
      expect(matchesPermissionRule(rule, admin)).toBe(true);
      expect(matchesPermissionRule(rule, customer)).toBe(false);
    }
  });

  it("classifies the account-security link as explicit self-service, not unlisted", () => {
    // `{}` is a deliberate public rule; an unlisted id is indistinguishable from a forgotten one (decision 17).
    expect(Object.hasOwn(ADMIN_ROUTE_PERMISSIONS, "account_security")).toBe(true);
    expect(ADMIN_ROUTE_PERMISSIONS.account_security).toEqual({});
  });

  it("classifies the account page as explicit self-service, not unlisted", () => {
    // The shell's account section now carries two items; both are the caller's own surface, so `{}` is deliberate and
    // explicit — an unlisted id is indistinguishable from a forgotten one (decision 17).
    expect(Object.hasOwn(ADMIN_ROUTE_PERMISSIONS, "account")).toBe(true);
    expect(ADMIN_ROUTE_PERMISSIONS.account).toEqual({});
    expect(COMPONENT_PERMISSIONS.AccountAdminForm).toEqual({});
    const customer = new Set<string>(expandPermissions(["customer"]));
    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.account, customer)).toBe(true);
  });

  it("gates the team role action at the same authority the route accepts", () => {
    // The route accepts `scope:manage` or `auth:manage`; the action table said admin-only, so the projection would have
    // stripped a control the access manager is allowed to use (L59 review P2).
    expect(ACTION_PERMISSIONS.updateTeamUserRole).toEqual({
      any: [PERMISSIONS.AUTH_MANAGE, PERMISSIONS.SCOPE_MANAGE],
    });
  });

  it("gates the unified Access route like both of its former entries", () => {
    expect(ADMIN_ROUTE_PERMISSIONS.access).toEqual({
      any: [PERMISSIONS.AUTH_MANAGE, PERMISSIONS.SCOPE_MANAGE],
    });
    expect(ADMIN_ROUTE_PERMISSIONS.access).toEqual(ADMIN_ROUTE_PERMISSIONS.users);
    expect(ADMIN_ROUTE_PERMISSIONS.access).toEqual(ADMIN_ROUTE_PERMISSIONS.scope);
  });

  it("classifies the identity-provider shortcut as auth/content access, not public", () => {
    const rule = ADMIN_ROUTE_PERMISSIONS.auth_providers;
    expect(rule).toBeDefined();
    expect(rule).toEqual({ any: [PERMISSIONS.AUTH_MANAGE, PERMISSIONS.CONTENT_DRAFT_WRITE] });
    // A storefront-only customer must not receive the dashboard card for it.
    expect(matchesPermissionRule(rule, new Set(expandPermissions(["customer"])))).toBe(false);
  });

  it("keeps display language self-service and the platform fallback platform-only", () => {
    // M3 (placement corrected): the language form only touches the signed-in caller's own
    // preference (self-only endpoints), so it is public like AccountAdminForm; it now lives in
    // My account, whose route is self-service on both surfaces.
    expect(COMPONENT_PERMISSIONS.DisplayLanguageForm).toEqual({});
    expect(ADMIN_ROUTE_PERMISSIONS.account).toEqual({});
    expect(ADMIN_ROUTE_PERMISSIONS.platform_account).toEqual({
      all: [PERMISSIONS.RELEASES_PLATFORM_READ],
    });
    expect(ADMIN_ROUTE_PERMISSIONS.platform_language_settings).toEqual({
      all: [PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE],
    });
    expect(COMPONENT_PERMISSIONS.PlatformAdminFallbackForm).toEqual(
      ADMIN_ROUTE_PERMISSIONS.platform_language_settings,
    );
    expect(ACTION_PERMISSIONS.saveDisplayLanguage).toEqual({});
    expect(ACTION_PERMISSIONS.savePlatformAdminLanguage).toEqual(
      ADMIN_ROUTE_PERMISSIONS.platform_language_settings,
    );

    // A storefront-only customer can open My account and set their own preference; it has no
    // effect on the public storefront.
    const customer = new Set<string>(expandPermissions(["customer"]));
    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.account, customer)).toBe(true);
    for (const role of STAFF_ROLES) {
      expect(
        matchesPermissionRule(
          ADMIN_ROUTE_PERMISSIONS.account,
          new Set<string>(expandPermissions([role])),
        ),
        role,
      ).toBe(true);
    }
    // The platform routes are never tenant-grantable; the fallback is never self-service.
    for (const role of STAFF_ROLES) {
      expect(
        matchesPermissionRule(
          ADMIN_ROUTE_PERMISSIONS.platform_language_settings,
          new Set<string>(expandPermissions([role])),
        ),
        role,
      ).toBe(false);
    }
    const operator = new Set<string>(permissionsForServiceRoles(["platform_operator"]));
    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.platform_account, operator)).toBe(true);
    expect(
      matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.platform_language_settings, operator),
    ).toBe(true);
    // The self-service action rule states no permission; the platform fallback write names the key.
    expect(matchesPermissionRule(ACTION_PERMISSIONS.saveDisplayLanguage, granted())).toBe(true);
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
