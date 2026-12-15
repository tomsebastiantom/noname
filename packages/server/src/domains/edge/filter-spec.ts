import {
  ACTION_PERMISSIONS,
  ADMIN_ROUTE_PERMISSIONS,
  COMPONENT_PERMISSIONS,
  matchesPermissionRule,
} from "@noname/auth";
import { catalogActionProps } from "@noname/catalog";
import { hasChrome } from "@noname/catalog/capabilities";
import { extensionAdminPermissionRules } from "@noname/extensions/admin-panels";

/**
 * Permission projection for layout documents (docs/2026-11-16/PERMISSION-PROJECTION-RFC.md).
 *
 * Pure: the same spec and the same permission set always produce the same result, with no I/O. Called from the edge
 * schema resolver after the layout (and its audience variant) has been resolved, so the client only ever receives what
 * the session may see.
 *
 * Unclassified components are public here. That is safe because the catalog completeness test (RFC decision 17)
 * requires every admin component to be classified before a build can pass — so "not in COMPONENT_PERMISSIONS" means
 * "core/public", not "someone forgot".
 */
type SpecElement = {
  type?: unknown;
  props?: Record<string, unknown>;
  children?: unknown;
  visible?: unknown;
  [key: string]: unknown;
};

export type Spec = {
  root?: unknown;
  elements?: Record<string, SpecElement>;
  state?: unknown;
  [key: string]: unknown;
};

export type DroppedBlock = { component: string; reason: "permission" };

/**
 * CON-06: the projection's **output** is validated against the catalogue.
 *
 * The transport contract keeps `layout`/`shell` as `unknown` on purpose — the payload belongs to the catalogue, not to
 * transport — so the only place that can check the projected spec is the domain that produced it. Dropping blocks cannot
 * make a spec invalid by itself, which is exactly why a violation here is a signal worth surfacing rather than a routine
 * outcome: it means the projection produced something the renderer cannot use.
 */
export type ProjectionResult = {
  /** `null` when the root itself was withheld — the caller renders the no-access layout (decision 19). */
  spec: Spec | null;
  dropped: DroppedBlock[];
  /** Action names removed from surviving elements because the caller lacks the write capability. */
  strippedActions: string[];
  /** Nav ids removed from the shell because the caller lacks the route capability. */
  removedNav: string[];
};

const NAV_PROP_NAMES = ["navItems", "settingsItems", "observabilityItems", "accountItems"] as const;

/**
 * Extension panels own their permission rules; the platform tables hold only platform surfaces. The merge is
 * computed once per call so tests and boot checks can create a fresh table, and a new extension never edits
 * `@noname/auth`.
 */
const EXTENSION_PERMISSIONS = extensionAdminPermissionRules();

function componentRequirement(type: string) {
  if (Object.hasOwn(EXTENSION_PERMISSIONS.components, type)) {
    return EXTENSION_PERMISSIONS.components[type];
  }
  return Object.hasOwn(COMPONENT_PERMISSIONS, type) ? COMPONENT_PERMISSIONS[type] : undefined;
}

function routeRequirement(id: string) {
  if (Object.hasOwn(ADMIN_ROUTE_PERMISSIONS, id)) return ADMIN_ROUTE_PERMISSIONS[id];
  if (Object.hasOwn(EXTENSION_PERMISSIONS.routes, id)) return EXTENSION_PERMISSIONS.routes[id];
  return undefined;
}

function filterNavItems(
  items: unknown,
  permissions: ReadonlySet<string>,
  removedNav: string[],
  hiddenNav: ReadonlySet<string>,
): unknown {
  if (!Array.isArray(items)) return items;
  const kept: unknown[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") {
      kept.push(item);
      continue;
    }
    const record = item as Record<string, unknown>;
    const id = record.id;
    if (typeof id !== "string") {
      kept.push(item);
      continue;
    }
    if (hiddenNav.has(id)) {
      removedNav.push(id);
      continue;
    }
    const rule = routeRequirement(id);
    if (rule && !matchesPermissionRule(rule, permissions)) {
      removedNav.push(id);
      continue;
    }
    // Nested groups are recursive: a group stays only when it still has at least one visible child. The group id
    // itself is structural, so an unlisted group is public (decision 17) and never grants access to a child.
    if (Array.isArray(record.children)) {
      const children = filterNavItems(record.children, permissions, removedNav, hiddenNav);
      if (!Array.isArray(children) || children.length === 0) continue;
      kept.push({ ...record, children });
    } else {
      kept.push(item);
    }
  }
  return kept;
}

/**
 * Strip every action the caller may not run, from every prop the catalogue declares as an action prop for this component — not just `props.action`.
 * Unclassified components declare no action props, so a core block is untouched (CAT-05).
 */
function filterAction(
  type: string,
  props: Record<string, unknown> | undefined,
  permissions: ReadonlySet<string>,
  strippedActions: string[],
): Record<string, unknown> | undefined {
  if (!props) return props;
  const declared = catalogActionProps(type);
  const names = declared.length > 0 ? declared : ["action"];
  let rest: Record<string, unknown> | undefined;
  for (const name of names) {
    const action = rest?.[name] ?? props[name];
    if (typeof action !== "string" || !Object.hasOwn(ACTION_PERMISSIONS, action)) continue;
    if (matchesPermissionRule(ACTION_PERMISSIONS[action], permissions)) continue;
    rest = { ...(rest ?? props) };
    delete rest[name];
    delete rest[`${name}Params`];
    strippedActions.push(action);
  }
  return rest ?? props;
}

export function filterSpecForPermissions(
  spec: Spec,
  permissions: ReadonlySet<string>,
  options: { hiddenNavIds?: Iterable<string> } = {},
): ProjectionResult {
  const result: ProjectionResult = { spec, dropped: [], strippedActions: [], removedNav: [] };
  const hiddenNav = new Set(options.hiddenNavIds ?? []);
  const elements = spec.elements;
  if (!elements || typeof elements !== "object") return result;

  const rootId = typeof spec.root === "string" ? spec.root : null;
  const kept = new Set<string>();

  for (const [id, element] of Object.entries(elements)) {
    const type = element?.type;
    if (typeof type !== "string") {
      kept.add(id);
      continue;
    }
    const rule = componentRequirement(type);
    if (!matchesPermissionRule(rule, permissions)) {
      result.dropped.push({ component: type, reason: "permission" });
      continue;
    }
    kept.add(id);
  }

  if (rootId && !kept.has(rootId)) {
    result.spec = null;
    return result;
  }

  // Prune nodes that are no longer reachable from the root — dropping a container can orphan a whole subtree.
  const reachable = new Set<string>();
  const queue: string[] = rootId ? [rootId] : [...kept];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (reachable.has(id) || !kept.has(id)) continue;
    reachable.add(id);
    const children = elements[id]?.children;
    if (Array.isArray(children)) {
      for (const child of children) if (typeof child === "string") queue.push(child);
    }
  }

  const nextElements: Record<string, SpecElement> = {};
  for (const id of reachable) {
    const element = elements[id];
    if (!element) continue;
    const next: SpecElement = { ...element };
    if (Array.isArray(element.children)) {
      next.children = element.children.filter(
        (child) => typeof child === "string" && reachable.has(child),
      );
    }
    if (hasChrome(typeof element.type === "string" ? element.type : null) && element.props) {
      const props: Record<string, unknown> = { ...element.props };
      for (const propName of NAV_PROP_NAMES) {
        if (props[propName] !== undefined) {
          props[propName] = filterNavItems(
            props[propName],
            permissions,
            result.removedNav,
            hiddenNav,
          );
        }
      }
      next.props = props;
    }
    // Dashboard shortcut lists (e.g. AdminHome `links`) are data in the document, not shell nav, so they need the same
    // route-permission filter — otherwise removing the client rule table would hand a user links they cannot open.
    if (next.props?.links !== undefined) {
      next.props = {
        ...next.props,
        links: filterNavItems(next.props.links, permissions, result.removedNav, hiddenNav),
      };
    }
    const propsWithoutActions = filterAction(
      typeof next.type === "string" ? next.type : "",
      next.props as Record<string, unknown> | undefined,
      permissions,
      result.strippedActions,
    );
    if (propsWithoutActions) next.props = propsWithoutActions;
    nextElements[id] = next;
  }

  result.spec = { ...spec, elements: nextElements };
  return result;
}
