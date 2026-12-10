import { ADMIN_ROUTE_PERMISSIONS, expandPermissions, matchesPermissionRule } from "@noname/auth";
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

type NavItem = { id: string; href: string };
type ShellNavProps = {
  navItems?: NavItem[];
  settingsItems?: NavItem[];
  observabilityItems?: NavItem[];
  /** Normalised by the edge from `accountSecurityHref`; present in the seed once L59 adds account surfaces. */
  accountItems?: NavItem[];
  accountSecurityHref?: string;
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
  return [
    ...(props.navItems ?? []),
    ...(props.settingsItems ?? []),
    ...(props.observabilityItems ?? []),
    ...(props.accountItems ?? []),
  ].map((item) => item.id);
}

/** The dashboard shortcut ids (`adminHomeSpec`'s `links`) — a fourth list that already drifted from the sidebar. */
function homeLinkIds(): string[] {
  const spec = layoutSpec("admin_home");
  const elements = spec.elements as Record<string, { props?: { links?: NavItem[] } }>;
  const withLinks = Object.values(elements).find((element) => element.props?.links !== undefined);
  return (withLinks?.props?.links ?? []).map((item) => item.id);
}

/**
 * The account link is a single `href` prop on the shell, not a nav item, so its route id has to be resolved from the
 * catalogue declaration (`nav`). That indirection is exactly why it escaped the filter: it was rendered from the raw
 * href instead of a filtered list.
 */
function accountNavId(): string {
  const href = shellNavProps().accountSecurityHref;
  if (!href) throw new Error("the admin shell seed has no accountSecurityHref");
  const layout = LAYOUT_CATALOGUE.find((candidate) =>
    (candidate.paths ?? []).some((path) => path.path === href),
  );
  if (!layout?.nav) throw new Error(`no catalogue layout declares a nav id for ${href}`);
  return layout.nav;
}

function seededRouteIds(): string[] {
  return [...new Set([...shellNavIds(), ...homeLinkIds(), accountNavId()])];
}

describe("admin route rules are complete", () => {
  it("declares the account link as a nav id the route table can classify", () => {
    expect(accountNavId()).toBe("account_security");
  });

  it("classifies every nav id the admin shell and dashboard seeds render", () => {
    const missing = seededRouteIds().filter((id) => !Object.hasOwn(ADMIN_ROUTE_PERMISSIONS, id));

    expect(missing).toEqual([]);
  });

  it("withholds every admin surface from a storefront-only customer except self-service account security", () => {
    const customer = new Set<string>(expandPermissions(["customer"]));
    const kept = seededRouteIds().filter((id) =>
      matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS[id], customer),
    );

    expect(kept).toEqual(["account_security"]);
  });

  it("keeps Forms for a content drafter", () => {
    const editor = new Set<string>(expandPermissions(["editor"]));

    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.forms, editor)).toBe(true);
  });
});
