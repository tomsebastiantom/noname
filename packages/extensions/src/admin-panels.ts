import { isKnownPermission, type PermissionName, type PermissionRule } from "@noname/auth";
import { commerceAdminContribution } from "./commerce/admin-panel";

/**
 * What an extension contributes to the admin surface.
 *
 * Before this module an extension could contribute components and actions but not a panel: its route, sidebar item,
 * layout spec, labels and permission rules all had to be edited into `@noname/layout-defaults` and `@noname/auth`.
 * The declaration is plain data (no React), so the client route table, the origin's permission projection and the
 * layout catalogue can all read the same statement.
 */
export type ExtensionAdminNavSection = "nav" | "settings" | "observability";

export type ExtensionAdminPanel = {
  /** Layout template key, e.g. `admin_orders`. */
  key: string;
  path: string;
  prefix?: boolean;
  /** Admin route id (also the shell nav id unless `nav.id` is given). */
  adminRouteId: string;
  /** Catalog component type rendered by the panel's layout spec. */
  component: string;
  /** The capability a session needs to receive the component, route and nav item. */
  permission: PermissionRule;
  /** Full layout spec. The panel owns its labels; the platform only composes and filters it. */
  spec: Record<string, unknown>;
  nav?: {
    section: ExtensionAdminNavSection;
    id: string;
    label: string;
    description: string;
  };
};

/**
 * An optional attention probe for the admin overview.
 *
 * The capability is read with the viewer's own session; an extension that is not installed, or a viewer without its
 * permission, simply answers unavailable and the card is omitted. `items` counts the returned rows and reports
 * `hasMore` from the page cursor (`nextCursor`) — the shape `commerce.orders.search` already returns.
 */
export type ExtensionOverviewProbe = {
  id: string;
  capability: string;
  input: Record<string, unknown>;
  href: string;
  label: string;
  description: string;
};

export type ExtensionAdminContribution = {
  panels: readonly ExtensionAdminPanel[];
  overviewProbes?: readonly ExtensionOverviewProbe[];
};

export const extensionAdminContributions: Record<string, ExtensionAdminContribution> = {
  commerce: commerceAdminContribution,
};

export interface ExtensionAdminPermissionTables {
  components: Record<string, PermissionRule>;
  routes: Record<string, PermissionRule>;
}

/** Flatten a contribution map into the statements the platform composes. */
export function extensionAdminPanelEntries(): Array<{
  extension: string;
  panel: ExtensionAdminPanel;
}> {
  return Object.entries(extensionAdminContributions).flatMap(([extension, contribution]) =>
    contribution.panels.map((panel) => ({ extension, panel })),
  );
}

/** Sidebar items an extension adds to one shell section, in declaration order. */
export function extensionAdminNavItems(
  section: ExtensionAdminNavSection,
): Array<{ id: string; href: string }> {
  return extensionAdminPanelEntries().flatMap(({ panel }) =>
    panel.nav?.section === section ? [{ id: panel.nav.id, href: panel.path }] : [],
  );
}

export function extensionAdminNavLabels(section: ExtensionAdminNavSection): Record<string, string> {
  return Object.fromEntries(
    extensionAdminPanelEntries().flatMap(({ panel }) =>
      panel.nav?.section === section ? [[panel.nav.id, panel.nav.label]] : [],
    ),
  );
}

export function extensionAdminNavDescriptions(): Record<string, string> {
  return Object.fromEntries(
    extensionAdminPanelEntries().flatMap(({ panel }) =>
      panel.nav ? [[panel.nav.id, panel.nav.description]] : [],
    ),
  );
}

/**
 * Component and route permission rules declared by extensions.
 *
 * The projection adds these to the platform tables; there is no second hand-maintained copy in `@noname/auth`.
 */
export function extensionAdminPermissionRules(): ExtensionAdminPermissionTables {
  const tables: ExtensionAdminPermissionTables = { components: {}, routes: {} };
  for (const { panel } of extensionAdminPanelEntries()) {
    tables.components[panel.component] = panel.permission;
    tables.routes[panel.nav?.id ?? panel.adminRouteId] = panel.permission;
    tables.routes[panel.adminRouteId] = panel.permission;
  }
  return tables;
}

/** Every permission key an extension panel references, for the boot reference check. */
export function extensionAdminPermissionReferences(): PermissionName[] {
  const keys = new Set<PermissionName>();
  for (const { panel } of extensionAdminPanelEntries()) {
    for (const key of panel.permission.all ?? []) keys.add(key);
    for (const key of panel.permission.any ?? []) keys.add(key);
  }
  return [...keys];
}

/**
 * Fail closed at boot when an extension panel names a permission nobody declared.
 *
 * Mirrors `assertCapabilityPermissionReferences` for the platform tables: a misspelled vertical key would otherwise
 * silently withdraw the panel from every session and nothing would say why.
 */
export function assertExtensionAdminPermissionReferences(): void {
  const missing = extensionAdminPermissionReferences().filter((key) => !isKnownPermission(key));
  if (missing.length > 0) {
    throw new Error(
      `extension admin panels reference undeclared permission(s): ${missing.join(", ")}`,
    );
  }
}

/** Nav ids that belong to an extension the organization does not have installed. */
export function extensionAdminNavIdsNotInstalled(enabled: Iterable<string>): string[] {
  const installed = new Set(enabled);
  return extensionAdminPanelEntries().flatMap(({ extension, panel }) =>
    panel.nav && !installed.has(extension) ? [panel.nav.id] : [],
  );
}

export function extensionOverviewProbes(): Array<ExtensionOverviewProbe & { extension: string }> {
  return Object.entries(extensionAdminContributions).flatMap(([extension, contribution]) =>
    (contribution.overviewProbes ?? []).map((probe) => ({ ...probe, extension })),
  );
}

export function extensionOverviewProbeLabels(): Record<
  string,
  { label: string; description: string }
> {
  return Object.fromEntries(
    extensionOverviewProbes().map((probe) => [
      probe.id,
      { label: probe.label, description: probe.description },
    ]),
  );
}
