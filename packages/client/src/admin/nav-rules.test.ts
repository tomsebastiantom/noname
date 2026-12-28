import { ADMIN_ROUTE_PERMISSIONS, expandPermissions, matchesPermissionRule } from "@noname/auth";
import { layoutEntry } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";

/**
 * Navigation membership is now derived from the admin manifest's explicit menus
 * (`manifest.navigation`), not from route flags or shell props. These remaining checks pin the
 * capability table the seed data copies its
 * `requiredPermissions` from: the account page stays self-service, and authoring surfaces stay
 * staff-only. Seed route records are validated and permission-filtered by the registry service.
 */
describe("admin route capability rules stay the source for seeded route permissions", () => {
  it("ships no static nav list in the admin shell", () => {
    const spec = layoutEntry("admin_shell")?.spec as
      { elements?: Record<string, { props?: Record<string, unknown> }> } | undefined;
    const props = Object.values(spec?.elements ?? {})[0]?.props ?? {};
    expect(props.navItems).toEqual([]);
    expect(props.settingsItems).toEqual([]);
    expect(props.accountItems).toEqual([]);
    expect(props.nav).toEqual({});
  });

  it("keeps the account page explicit self-service", () => {
    expect(ADMIN_ROUTE_PERMISSIONS.account).toEqual({});
    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.account, new Set())).toBe(true);
  });

  it("withholds admin authoring surfaces from a storefront-only customer", () => {
    const customer = new Set<string>(expandPermissions(["customer"]));
    const kept = Object.entries(ADMIN_ROUTE_PERMISSIONS)
      .filter(([, rule]) => matchesPermissionRule(rule, customer))
      .map(([id]) => id);
    expect(kept).toEqual(expect.arrayContaining(["account", "account_security"]));
    expect(kept).not.toContain("home");
    expect(kept).not.toContain("forms");
    expect(kept).not.toContain("content");
  });

  it("keeps Forms for a content drafter", () => {
    const editor = new Set<string>(expandPermissions(["editor"]));
    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.forms, editor)).toBe(true);
  });
});
