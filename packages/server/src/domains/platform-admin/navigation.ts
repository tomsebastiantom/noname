import {
  type AdminManifestNavigation,
  type AdminManifestRoute,
  type MenuLink,
  type MenuNode,
  compareAdminNavigationMenuIds,
  resolveMenuLinkLabel,
  validateNavigationMenus,
} from "@noname/contracts";
import { InvalidNavigationError } from "../../kernel/errors/domain-error";
import type { PlatformAdminNavigationEntry } from "./ports";

/**
 * Pure manifest navigation projection (RFC — Admin navigation menus as content, 2026-12-28, L140).
 *
 * Route projection is the authority and runs first in the service: this module consumes only the
 * caller's surviving projected routes. It then:
 *  1. validates the full published menu list with the shared cross-menu validator;
 *  2. filters every `adminRoute` link to route ids that survived projection, defaulting the link
 *     label to the (already localized) target route title;
 *  3. drops empty groups recursively and empty menus;
 *  4. returns menus in canonical manifest order (`admin.sidebar`, `admin.profile`, then ids
 *     lexicographic) with each menu's authored array order preserved.
 *
 * A syntactically valid reference to a missing/unpublished/archived/filtered route is pruned, not
 * an error. A malformed stored tree (bad shape, duplicate node/menu ids, unsupported target) is a
 * fail-closed typed `INVALID_NAVIGATION` error, never a partial manifest.
 */
export interface ProjectAdminNavigationInput {
  /** Published platform-org navigation entries (published shared slice only). */
  entries: readonly PlatformAdminNavigationEntry[];
  /** The caller's already-projected manifest routes (localized titles). */
  routes: readonly Pick<AdminManifestRoute, "id" | "title">[];
}

function pruneNodes(
  nodes: readonly MenuNode[],
  routeTitles: ReadonlyMap<string, string>,
): MenuNode[] {
  const surviving: MenuNode[] = [];
  for (const node of nodes) {
    if (node.kind === "link") {
      if (node.target.kind !== "adminRoute") continue;
      const targetTitle = routeTitles.get(node.target.routeId);
      if (targetTitle === undefined) continue;
      const label = resolveMenuLinkLabel(node, targetTitle);
      const projected: MenuLink = {
        id: node.id,
        kind: "link",
        ...(label === undefined ? {} : { label }),
        ...(node.icon === undefined ? {} : { icon: node.icon }),
        target: node.target,
      };
      surviving.push(projected);
      continue;
    }
    const children = pruneNodes(node.children, routeTitles);
    if (children.length === 0) continue;
    surviving.push({
      id: node.id,
      kind: "group",
      ...(node.label === undefined ? {} : { label: node.label }),
      children,
    });
  }
  return surviving;
}

export function projectAdminNavigation(
  input: ProjectAdminNavigationInput,
): AdminManifestNavigation {
  const candidate = {
    menus: input.entries.map((entry) => ({
      id: entry.data.menu,
      nodes: entry.data.nodes,
    })),
  };
  const validated = validateNavigationMenus(candidate);
  if (!validated.valid) {
    throw new InvalidNavigationError("navigation_menu", validated.errors);
  }
  const routeTitles = new Map(input.routes.map((route) => [route.id, route.title]));
  return {
    menus: validated.value.menus
      .map((menu) => ({ id: menu.id, nodes: pruneNodes(menu.nodes, routeTitles) }))
      .filter((menu) => menu.nodes.length > 0)
      .sort((left, right) => compareAdminNavigationMenuIds(left.id, right.id)),
  };
}
