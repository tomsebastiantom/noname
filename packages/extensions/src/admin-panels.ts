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

/**
 * An extension-owned sidebar group. Panels in the same section that name its `id` in `nav.group` render as children
 * of this collapsible group, ordered by their own `order`. A group with no visible children (for example because the
 * extension is not installed or the caller lacks every child permission) is pruned by the permission projection.
 */
export type ExtensionAdminNavGroup = {
  section: ExtensionAdminNavSection;
  id: string;
  label: string;
  description?: string;
  /** Lower values render first within the section; the declaration order breaks ties. */
  order?: number;
  /** Sidebar groups are collapsible; this controls whether they start open (default true). */
  defaultExpanded?: boolean;
};

/** One node in a section's sidebar tree: a link, or a group of links. */
export type ExtensionAdminNavItem = {
  id: string;
  href?: string;
  defaultExpanded?: boolean;
  children?: ExtensionAdminNavItem[];
};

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
    /** Optional parent group id declared in the contribution's `groups`. */
    group?: string;
    /** Lower values render first within its group or section; declaration order breaks ties. */
    order?: number;
  };
  /**
   * Explicit platform-owned navigation-menu contribution (RFC admin navigation, L140). The
   * platform navigation seed writes this node into the named menu entry; the target route is the
   * panel's deterministic seed route (`admin_route.<adminRouteId>`). `nav` stays for the legacy
   * edge/route-derived sidebar helpers in this phase; the menu seed never reads it.
   */
  menu?: ExtensionAdminMenuContribution;
};

/** One extension contribution to a platform-org navigation menu edge. */
export type ExtensionAdminMenuContribution = {
  /** Stable menu id (for example `admin.sidebar`). */
  menuId: string;
  /** Existing group node id in that menu; omitted inserts the link at the menu root. */
  groupId?: string;
  /** Stable menu-node id, unique across the platform org's menus (label-pack key). */
  nodeId: string;
  /** Base label; admin label packs may translate the node by id. */
  label: string;
  icon?: string | null;
  /** Position within the target group/root, matching the menu's static array order. */
  order: number;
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
  groups?: readonly ExtensionAdminNavGroup[];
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

/** Explicit navigation-menu contributions declared by every extension panel. */
export function extensionAdminMenuContributions(): Array<{
  extension: string;
  panel: ExtensionAdminPanel;
  menu: ExtensionAdminMenuContribution;
}> {
  return extensionAdminPanelEntries().flatMap(({ extension, panel }) =>
    panel.menu ? [{ extension, panel, menu: panel.menu }] : [],
  );
}

function extensionAdminNavLayout(section: ExtensionAdminNavSection): {
  groups: Array<{ group: ExtensionAdminNavGroup; index: number }>;
  panels: Array<{
    panel: ExtensionAdminPanel;
    index: number;
  }>;
} {
  const groups = Object.values(extensionAdminContributions).flatMap((contribution) =>
    (contribution.groups ?? [])
      .filter((group) => group.section === section)
      .map((group, index) => ({ group, index })),
  );
  const panels = extensionAdminPanelEntries().flatMap(({ panel }, index) =>
    panel.nav?.section === section ? [{ panel, index }] : [],
  );
  const groupIds = new Set<string>();
  for (const { group } of groups) {
    if (groupIds.has(group.id)) {
      throw new Error(`duplicate extension admin nav group "${group.id}" in "${section}"`);
    }
    groupIds.add(group.id);
  }
  for (const { panel } of panels) {
    if (panel.nav?.group && !groupIds.has(panel.nav.group)) {
      throw new Error(
        `extension admin panel "${panel.key}" references unknown nav group "${panel.nav.group}"`,
      );
    }
    if (groupIds.has(panel.nav?.id ?? "")) {
      throw new Error(
        `extension admin panel "${panel.key}" reuses the nav group id "${panel.nav?.id}"`,
      );
    }
  }
  return { groups, panels };
}

/**
 * Sidebar entries an extension adds to one shell section: flat links and collapsible groups, sorted by `order`
 * (declaration order on ties). A group is emitted only while it has visible panels; unknown group references fail
 * loudly at composition time.
 */
export function extensionAdminNavItems(section: ExtensionAdminNavSection): ExtensionAdminNavItem[] {
  const { groups, panels } = extensionAdminNavLayout(section);
  const top: Array<{ order: number; index: number; item: ExtensionAdminNavItem }> = [];
  let sequence = 0;
  for (const { group } of groups) {
    const children = panels
      .filter(({ panel }) => panel.nav?.group === group.id)
      .sort(
        (left, right) =>
          (left.panel.nav?.order ?? 0) - (right.panel.nav?.order ?? 0) || left.index - right.index,
      )
      .map(({ panel }) => ({ id: panel.nav!.id, href: panel.path }));
    if (children.length === 0) continue;
    top.push({
      order: group.order ?? 0,
      index: sequence++,
      item: {
        id: group.id,
        ...(group.defaultExpanded !== undefined ? { defaultExpanded: group.defaultExpanded } : {}),
        children,
      },
    });
  }
  for (const { panel } of panels) {
    if (panel.nav?.group) continue;
    top.push({
      order: panel.nav?.order ?? 0,
      index: sequence++,
      item: { id: panel.nav!.id, href: panel.path },
    });
  }
  top.sort((left, right) => left.order - right.order || left.index - right.index);
  return top.map(({ item }) => item);
}

export function extensionAdminNavLabels(section: ExtensionAdminNavSection): Record<string, string> {
  const { groups, panels } = extensionAdminNavLayout(section);
  const labels: Record<string, string> = {};
  for (const { group } of groups) labels[group.id] = group.label;
  for (const { panel } of panels) labels[panel.nav!.id] = panel.nav!.label;
  return labels;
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
