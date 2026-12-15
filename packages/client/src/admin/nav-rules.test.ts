import { ADMIN_ROUTE_PERMISSIONS, expandPermissions, matchesPermissionRule } from "@noname/auth";
import { extensionAdminPermissionRules } from "@noname/extensions/admin-panels";
import { LAYOUT_CATALOGUE } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";

/**
 * The admin nav table is the **only** route-visibility authority (docs/2026-11-16/PERMISSION-PROJECTION-RFC.md):
 * the edge drops nav ids whose rule the session does not satisfy, and `filter-spec.ts` treats an **unlisted** id as
 * public. A hand-copied completeness list in `@noname/auth` therefore could not catch the next item someone added —
 * it omitted `forms`, and a storefront-only customer received the Forms item (ADMIN-ACCESS §2.5).
 *
 * These tests derive the id set from the **shipped seed specs** in `LAYOUT_CATALOGUE` (the same documents the server
 * seeds, so a new nav item or dashboard shortcut cannot be added without failing here). They live in the client
 * because only this package may legally import both the capability table and the layout catalogue: importing the
 * catalogue from the kernel would couple the permission vocabulary to seed data.
 */

type NavItem = { id: string; href?: string; children?: NavItem[] };
type ShellNavProps = {
  navItems?: NavItem[];
  settingsItems?: NavItem[];
  observabilityItems?: NavItem[];
  /** The account section's own nav list (L59): two self-service entries, filtered like every other nav item. */
  accountItems?: NavItem[];
  account?: Record<string, string>;
};

function layoutSpec(key: string): Record<string, unknown> {
  const layout = LAYOUT_CATALOGUE.find((candidate) => candidate.key === key);
  if (!layout) throw new Error(`seed layout "${key}" is missing from the catalogue`);
  return layout.spec as Record<string, unknown>;
}

function shellNavProps(): ShellNavProps {
  const spec = layoutSpec("admin_shell");
  const root = spec.root as string;
  const elements = spec.elements as Record<string, { props?: ShellNavProps }>;
  return elements[root]?.props ?? {};
}

/** The ids the user can click in the sidebar plus the shell's account link(s). */
function shellNavIds(): string[] {
  const props = shellNavProps();
  const items = [
    ...(props.navItems ?? []),
    ...(props.settingsItems ?? []),
    ...(props.observabilityItems ?? []),
    ...(props.accountItems ?? []),
  ];
  const linkIds = (nodes: readonly NavItem[]): string[] =>
    nodes.flatMap((item) => [...(item.href ? [item.id] : []), ...linkIds(item.children ?? [])]);
  return linkIds(items);
}

/** The dashboard shortcut ids (`adminHomeSpec`'s `links`) — a fourth list that already drifted from the sidebar. */
function homeLinkIds(): string[] {
  const spec = layoutSpec("admin_home");
  const elements = spec.elements as Record<string, { props?: { links?: NavItem[] } }>;
  const withLinks = Object.values(elements).find((element) => element.props?.links !== undefined);
  return (withLinks?.props?.links ?? []).map((item) => item.id);
}

function seededRouteIds(): string[] {
  return [...new Set([...shellNavIds(), ...homeLinkIds()])];
}

/** Platform rules plus the rules each extension panel declares for itself. */
const ROUTE_RULES: Record<string, Parameters<typeof matchesPermissionRule>[0]> = {
  ...ADMIN_ROUTE_PERMISSIONS,
  ...extensionAdminPermissionRules().routes,
};

describe("admin route rules are complete", () => {
  it("declares the account section as one explicit self-service nav item with a label", () => {
    const props = shellNavProps();
    expect(props.accountItems).toEqual([{ id: "account", href: "/admin/settings/account" }]);
    expect(props.account).toMatchObject({
      account: expect.any(String),
    });
  });

  it("classifies every nav id the admin shell and dashboard seeds render", () => {
    const missing = seededRouteIds().filter((id) => !Object.hasOwn(ROUTE_RULES, id));

    expect(missing).toEqual([]);
  });

  it("withholds every admin surface from a storefront-only customer except the self-service account page", () => {
    const customer = new Set<string>(expandPermissions(["customer"]));
    const kept = seededRouteIds().filter((id) => matchesPermissionRule(ROUTE_RULES[id], customer));

    expect(kept).toEqual(["account"]);
  });

  it("keeps Forms for a content drafter", () => {
    const editor = new Set<string>(expandPermissions(["editor"]));

    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.forms, editor)).toBe(true);
  });
});
