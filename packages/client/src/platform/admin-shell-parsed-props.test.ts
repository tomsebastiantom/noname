import { parseComponentProps } from "@noname/catalog";
import { describe, expect, it } from "vitest";
import { withParsedProps } from "./parsed-props";

/**
 * R2 (review round 2): the edge projects the shell's account nav into `accountItems`, and `AdminNav` renders only that
 * list — but the catalogue's `AdminShell` props schema did not declare it. The shipped shell only survived because its
 * props *fail* the schema parse (missing `activeNav`/`description`), and a failed parse renders the raw props. Any
 * schema-complete shell would have its `accountItems` stripped by the zod object, and the Account-security link would
 * vanish with no test noticing.
 *
 * These pin the seam: a schema-complete shell with `accountItems` keeps them through `parseComponentProps` and through
 * the registry wrapper (`withParsedProps`) that every catalogue component is rendered behind. H2 adds the other half:
 * the retired raw `accountSecurityHref` compatibility prop is no longer accepted, so a legacy shell cannot resurrect
 * the unfiltered link through the parse.
 */

const SHELL_PROPS = {
  // label props
  title: "Admin",
  description: null,
  sidebarTitle: "Admin",
  productName: "Noname",
  navigationLabel: "Admin navigation",
  openNavigationLabel: "Open navigation",
  closeNavigationLabel: "Close navigation",
  collapseNavigationLabel: "Collapse navigation",
  expandNavigationLabel: "Expand navigation",
  skipToContentLabel: "Skip to content",
  searchLabel: "Search",
  searchPlaceholder: "Search pages and actions…",
  searchDialogLabel: "Search pages and actions",
  searchCloseLabel: "Close search",
  searchNoResultsLabel: "No matching pages or actions.",
  searchPagesLabel: "Go to",
  searchActionsLabel: "Actions",
  notificationsLabel: "Notifications",
  notificationsUnreadAriaLabel: "Notifications, {count} unread",
  notificationsLoadingLabel: "Loading notifications…",
  notificationsEmptyLabel: "No notifications yet.",
  notificationsErrorLabel: "Notifications could not be loaded.",
  notificationsWriteErrorLabel: "Notifications could not be updated.",
  notificationsRetryLabel: "Retry",
  notificationsMarkAllReadLabel: "Mark all read",
  notificationsMarkReadLabel: "Mark as read",
  notificationsSettingsLabel: "Notification settings",
  searchOpenNotificationsLabel: "Open notifications",
  searchToggleNavigationLabel: "Toggle navigation",
  profileMenuLabel: "Account menu",
  profileNameFallbackLabel: "Account",
  workQueueCountAriaLabel: "{label}, {count} needing attention",
  settingsSectionLabel: "Settings",
  nav: { home: "Overview" },
  settings: { users: "Team members" },
  accountSecurity: "Account security",
  storefront: "Storefront",
  signOut: "Sign out",
  signIn: "Sign in",
  // config props — the required ones the shipped shell omits, supplied so the parse succeeds
  activeNav: "home",
  navItems: [{ id: "home", href: "/admin" }],
  settingsItems: [],
  storefrontHref: "/",
  // the projected account nav under test
  accountItems: [{ id: "account_security", href: "/admin/settings/security" }],
  account: { account_security: "Account security" },
};

const ACCOUNT_ITEMS = [{ id: "account_security", href: "/admin/settings/security" }];

describe("AdminShell accountItems survives the catalogue seam", () => {
  it("keeps the projected accountItems through parseComponentProps", () => {
    const parsed = parseComponentProps("AdminShell", SHELL_PROPS);

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.props.accountItems).toEqual(ACCOUNT_ITEMS);
    expect(parsed.props.account).toEqual({ account_security: "Account security" });
  });

  it("hands the projected accountItems to the component through withParsedProps", () => {
    const received: Array<Record<string, unknown>> = [];
    const registry = withParsedProps({
      AdminShell: (context: { props?: unknown }) => {
        received.push((context.props ?? {}) as Record<string, unknown>);
        return null;
      },
    } as unknown as Record<string, (context: never) => unknown>);

    const renderShell = registry.AdminShell as (context: { props?: unknown }) => unknown;
    renderShell({ props: SHELL_PROPS });

    expect(received[0]?.accountItems).toEqual(ACCOUNT_ITEMS);
  });

  it("no longer accepts the retired raw accountSecurityHref prop", () => {
    // The dead compatibility surface: a shell written before L59 still carries this single href. It must not survive
    // the schema seam, or a raw link that no permission rule saw would be renderable again.
    const parsed = parseComponentProps("AdminShell", {
      ...SHELL_PROPS,
      accountSecurityHref: "/admin/settings/security",
    });

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.props.accountSecurityHref).toBeUndefined();
  });

  it("keeps nested nav groups (children and defaultExpanded) through the catalogue seam", () => {
    const parsed = parseComponentProps("AdminShell", {
      ...SHELL_PROPS,
      navItems: [
        { id: "home", href: "/admin" },
        {
          id: "orders_group",
          defaultExpanded: true,
          children: [{ id: "orders", href: "/admin/orders" }],
        },
      ],
    });

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.props.navItems).toEqual([
      { id: "home", href: "/admin" },
      {
        id: "orders_group",
        defaultExpanded: true,
        children: [{ id: "orders", href: "/admin/orders" }],
      },
    ]);
  });
});
