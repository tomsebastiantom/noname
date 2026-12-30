import { ADMIN_PROFILE_MENU_ID, ADMIN_SIDEBAR_MENU_ID, type MenuNode } from "@noname/contracts";
import { extensionAdminMenuContributions } from "@noname/extensions/admin-panels";
import { adminSeedUuid } from "./admin-registry-seed";
import { ADMIN_ROUTE_SEEDS } from "./admin-registry-seed-data";

/**
 * Canonical platform-org navigation menus (RFC — Admin navigation menus as content, 2026-12-28).
 *
 * The platform org owns `admin.sidebar` and `admin.profile` once. This module is their only
 * authored source: labels, icons, group membership, array order and route targets live here, not
 * on the route records. Targets are expressed against the deterministic route seed keys
 * (`admin_route.<key>`); `materializeAdminNavigationMenus` resolves them with
 * `adminSeedUuid(orgId, route.seedKey)`, so the route contract carries no navigation metadata.
 *
 * The historical route metadata (sections/orders/icons/nav/profileMenu) was converted once, by
 * hand, before it was removed from the route contract: its Navigation section is the unlabelled
 * primary group, sections became labelled groups, route order became array order, hidden routes
 * are simply absent, and the account routes live only in `admin.profile`. Extension panels
 * contribute explicitly (menu id, group id, node id, label, icon, order); this seed and these
 * contributions are the only navigation authority.
 */

/** Build-time order for one canonical node; it is never stored on the menu tree. */
export type NavigationMenuSeedGroup = {
  id: string;
  kind: "group";
  label?: string | null;
  order: number;
  children: NavigationMenuSeedNode[];
};

export type NavigationMenuSeedLink = {
  id: string;
  kind: "link";
  /** Optional label override; omitted means "render the target route title". */
  label?: string | null;
  icon?: string | null;
  order: number;
  target: { kind: "adminRoute"; routeSeedKey: string };
};

export type NavigationMenuSeedNode = NavigationMenuSeedGroup | NavigationMenuSeedLink;

export interface NavigationMenuSeedDefinition {
  /** Stable menu id (`admin.sidebar` / `admin.profile`). */
  menu: string;
  /** Operator-facing name of the menu record, not a rendered link label. */
  title: string;
  nodes: NavigationMenuSeedNode[];
}

/** The unlabelled primary sidebar group; extension contributions target this group id. */
export const ADMIN_SIDEBAR_PRIMARY_GROUP_ID = "primary";

function link(
  id: string,
  routeSeedKey: string,
  order: number,
  icon: string,
): NavigationMenuSeedLink {
  return { id, kind: "link", order, icon, target: { kind: "adminRoute", routeSeedKey } };
}

function group(
  id: string,
  label: string | null,
  order: number,
  children: NavigationMenuSeedNode[],
): NavigationMenuSeedGroup {
  return { id, kind: "group", ...(label === null ? {} : { label }), order, children };
}

/**
 * The static admin sidebar tree before extension contributions. Group order is the owner-approved
 * sidebar IA: primary work, AI, Targeting (audiences + feature flags), Observability, Settings
 * last; Platform is a separate console group (pruned for tenant callers). The Account section is
 * gone because the account routes belong to `admin.profile`.
 */
function coreSidebarNodes(): NavigationMenuSeedNode[] {
  return [
    group(ADMIN_SIDEBAR_PRIMARY_GROUP_ID, null, 10, [
      link("home", "admin_route.home", 10, "home"),
      link("routes", "admin_route.routes", 20, "route"),
      link("content", "admin_route.content", 30, "content"),
      link("forms", "admin_route.forms", 40, "form"),
      link("workflows", "admin_route.workflows", 50, "workflow"),
      link("layout", "admin_route.layout", 60, "layout"),
    ]),
    group("ai", "AI", 20, [
      // The group id `ai` and the route key `ai` are different identities; the link node id is
      // `models` so node ids remain unique across the platform org's menus (label-pack keys).
      link("create", "admin_route.agents.create", 160, "ai"),
      link("reviews", "admin_route.agents.review", 165, "check"),
      link("agents", "admin_route.agents", 170, "agent"),
      link("models", "admin_route.ai", 180, "ai"),
      link("limits", "admin_route.ai.limits", 185, "ai"),
    ]),
    group("targeting", "Targeting", 30, [
      link("audiences", "admin_route.audiences", 160, "audience"),
      link("flags", "admin_route.flags", 210, "flag"),
    ]),
    group("observability", "Observability", 40, [
      link("errors", "admin_route.errors", 190, "error"),
      link("sessions", "admin_route.sessions", 195, "replay"),
      link("analytics", "admin_route.analytics", 200, "analytics"),
      link("ai-usage", "admin_route.ai.usage", 210, "analytics"),
      link("requests", "admin_route.requests", 230, "trace"),
    ]),
    group("settings", "Settings", 50, [
      link("auth", "admin_route.auth", 100, "auth"),
      link("languages", "admin_route.languages", 105, "language"),
      link("domain", "admin_route.domain", 110, "domain"),
      link("integrations", "admin_route.integrations", 120, "integration"),
      link("access", "admin_route.access", 130, "access"),
    ]),
    group("platform", "Platform", 60, [
      link("platform.home", "admin_route.platform.home", 10, "platform"),
      link("platform.admin-routes", "admin_route.platform.admin-routes", 20, "panels"),
      link("platform.llm", "admin_route.platform.llm", 30, "ai"),
      link("platform.language-fallback", "admin_route.platform.language-fallback", 50, "language"),
    ]),
  ];
}

/** The top-bar profile menu contains the tenant and platform account destinations once each. */
function coreProfileNodes(): NavigationMenuSeedNode[] {
  return [
    link("account", "admin_route.account", 10, "account"),
    link("platform.account", "admin_route.platform.account", 20, "account"),
  ];
}

function sortByOrder<T extends { order: number }>(nodes: readonly T[]): T[] {
  return [...nodes].sort((left, right) => left.order - right.order);
}

/** Insert one extension contribution into its declared group (or the menu root), preserving order. */
function insertContribution(
  nodes: NavigationMenuSeedNode[],
  contribution: {
    menuId: string;
    groupId?: string;
    nodeId: string;
    label: string;
    icon?: string | null;
    order: number;
  },
  routeSeedKey: string,
): NavigationMenuSeedNode[] {
  const contributionNode: NavigationMenuSeedLink = {
    id: contribution.nodeId,
    kind: "link",
    label: contribution.label,
    ...(contribution.icon !== undefined ? { icon: contribution.icon } : {}),
    order: contribution.order,
    target: { kind: "adminRoute", routeSeedKey },
  };
  if (contribution.groupId === undefined) return sortByOrder([...nodes, contributionNode]);
  const insertIntoGroups = (
    current: NavigationMenuSeedNode[],
  ): { nodes: NavigationMenuSeedNode[]; inserted: boolean } => {
    let inserted = false;
    const next = current.map((node) => {
      if (node.kind !== "group") return node;
      if (node.id === contribution.groupId) {
        inserted = true;
        return { ...node, children: sortByOrder([...node.children, contributionNode]) };
      }
      const nested = insertIntoGroups(node.children);
      if (!nested.inserted) return node;
      inserted = true;
      return { ...node, children: nested.nodes };
    });
    return { nodes: next, inserted };
  };
  const result = insertIntoGroups(nodes);
  if (!result.inserted) {
    throw new Error(
      `navigation menu seed: extension contribution '${contribution.nodeId}' references unknown group '${contribution.groupId}' in '${contribution.menuId}'`,
    );
  }
  return result.nodes;
}

/**
 * The canonical menu definitions with extension menu contributions applied. A contribution with an
 * unknown menu id is an error (the extension declares a menu nobody owns); extension links target
 * the deterministic `admin_route.<panel.adminRouteId>` seed route.
 */
export function navigationMenuSeedDefinitions(
  contributions: readonly {
    panel: { adminRouteId: string };
    menu: {
      menuId: string;
      groupId?: string;
      nodeId: string;
      label: string;
      icon?: string | null;
      order: number;
    };
  }[] = extensionAdminMenuContributions(),
): NavigationMenuSeedDefinition[] {
  const definitions: NavigationMenuSeedDefinition[] = [
    { menu: ADMIN_SIDEBAR_MENU_ID, title: "Admin sidebar", nodes: coreSidebarNodes() },
    { menu: ADMIN_PROFILE_MENU_ID, title: "Admin profile menu", nodes: coreProfileNodes() },
  ];
  for (const contribution of contributions) {
    const definition = definitions.find((candidate) => candidate.menu === contribution.menu.menuId);
    if (!definition) {
      throw new Error(
        `navigation menu seed: extension contribution '${contribution.menu.nodeId}' references unknown menu '${contribution.menu.menuId}'`,
      );
    }
    const routeSeedKey = `admin_route.${contribution.panel.adminRouteId}`;
    definition.nodes = insertContribution(definition.nodes, contribution.menu, routeSeedKey);
  }
  return definitions;
}

export interface MaterializedNavigationMenuSeed {
  menu: string;
  title: string;
  nodes: MenuNode[];
}

function materializeNode(
  node: NavigationMenuSeedNode,
  orgId: string,
  knownRouteSeedKeys: ReadonlySet<string>,
): MenuNode {
  if (node.kind === "group") {
    return {
      id: node.id,
      kind: "group",
      ...(node.label === undefined ? {} : { label: node.label }),
      children: sortByOrder(node.children).map((child) =>
        materializeNode(child, orgId, knownRouteSeedKeys),
      ),
    };
  }
  if (!knownRouteSeedKeys.has(node.target.routeSeedKey)) {
    throw new Error(
      `navigation menu seed: link '${node.id}' references unknown route seed key '${node.target.routeSeedKey}'`,
    );
  }
  return {
    id: node.id,
    kind: "link",
    ...(node.label === undefined ? {} : { label: node.label }),
    ...(node.icon === undefined ? {} : { icon: node.icon }),
    target: {
      kind: "adminRoute",
      routeId: adminSeedUuid(orgId, node.target.routeSeedKey),
    },
  };
}

/**
 * Resolve the canonical definitions against one org: deterministic `adminSeedUuid` route targets,
 * array order by the build-time node order, no numeric `order` stored on the tree.
 */
export function materializeAdminNavigationMenus(
  orgId: string,
  definitions: readonly NavigationMenuSeedDefinition[] = navigationMenuSeedDefinitions(),
): MaterializedNavigationMenuSeed[] {
  const knownRouteSeedKeys = new Set(ADMIN_ROUTE_SEEDS.map((route) => route.seedKey));
  return definitions.map((definition) => ({
    menu: definition.menu,
    title: definition.title,
    nodes: sortByOrder(definition.nodes).map((node) =>
      materializeNode(node, orgId, knownRouteSeedKeys),
    ),
  }));
}
