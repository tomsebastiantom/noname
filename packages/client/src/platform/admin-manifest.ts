import type { Spec } from "@json-render/core";
import { fetchWithSessionRecovery } from "@noname/auth/session-recovery";
import {
  ADMIN_PROFILE_MENU_ID,
  ADMIN_SIDEBAR_MENU_ID,
  ADMIN_MANIFEST_PATH,
  type AdminManifest,
  type AdminManifestNavigation,
  type AdminManifestPanel,
  type AdminManifestRoute,
  type AdminNavigationMenu,
  type MenuLink,
  type MenuNode,
  adminManifestSchema,
  resolveMenuLinkLabel,
} from "@noname/contracts";
import { HTTP_BUDGETS } from "@noname/http";
import { useSyncExternalStore } from "react";
import { apiHeaders } from "../auth/session";
import { clientSessionRecoveryOptions } from "../auth/session-refresh";
import { assertAdminPanelSpec } from "./admin-layout";
import {
  type AdminPanelCapabilityAccess,
  adminPanelCapabilitySpec,
} from "./admin-panel-capabilities";

/**
 * The signed-in caller's admin manifest — the only source of admin paths, navigation menus and
 * panel definitions. There is deliberately no static route/nav fallback: a missing, empty or
 * invalid manifest is an explicit error state, and an unmatched `/admin/...` path is "not
 * available".
 */
export type AdminManifestErrorCode =
  "unauthorized" | "forbidden" | "http" | "invalid" | "empty" | "stale";

export class AdminManifestError extends Error {
  readonly code: AdminManifestErrorCode;
  constructor(code: AdminManifestErrorCode, message: string) {
    super(message);
    this.name = "AdminManifestError";
    this.code = code;
  }
}

export type AdminManifestState =
  | { status: "idle"; manifest: null; error: null }
  | { status: "loading"; manifest: AdminManifest | null; error: null }
  | { status: "ready"; manifest: AdminManifest; error: null }
  | { status: "error"; manifest: AdminManifest | null; error: AdminManifestError };

let state: AdminManifestState = { status: "idle", manifest: null, error: null };
let generation = 0;
let inflight: { generation: number; promise: Promise<AdminManifest> } | null = null;
const listeners = new Set<() => void>();

function emit(next: AdminManifestState): void {
  state = next;
  for (const listener of listeners) listener();
}

export function getAdminManifestState(): AdminManifestState {
  return state;
}

export function subscribeAdminManifest(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAdminManifest(): AdminManifestState {
  return useSyncExternalStore(subscribeAdminManifest, getAdminManifestState, getAdminManifestState);
}

/**
 * Effective permission check for code-owned write affordances that are hardcoded inside a
 * component (not spec action props). `manifest.permissions` was computed from the verified server
 * actor, so platform operators get their platform grants even when `/session` omits them.
 */
export function manifestAllowsPermission(
  manifest: Pick<AdminManifest, "permissions"> | null | undefined,
  permission: string,
): boolean {
  return manifest?.permissions?.includes(permission) ?? false;
}

/** Login/logout or a role change: the cached manifest belongs to a different authority. */
export function resetAdminManifest(): void {
  // Bump the generation so a late completion from the previous authority can never emit ready or
  // error state into the new session's manifest store.
  generation += 1;
  inflight = null;
  emit({ status: "idle", manifest: null, error: null });
}

function manifestErrorForStatus(status: number): AdminManifestError {
  if (status === 401)
    return new AdminManifestError("unauthorized", "Your session has ended. Sign in again.");
  if (status === 403)
    return new AdminManifestError("forbidden", "Your account cannot load the admin manifest.");
  return new AdminManifestError("http", `The admin manifest could not be loaded (HTTP ${status}).`);
}

/**
 * Fetch/validate the manifest. Concurrent callers join one request; `fresh:true` replaces a ready
 * manifest after a publication change or authority change. A valid but empty manifest is kept
 * (the resolver then reports the explicit empty-manifest error for every admin path).
 */
export async function loadAdminManifest(options: { fresh?: boolean } = {}): Promise<AdminManifest> {
  if (!options.fresh && state.manifest) return state.manifest;
  if (!options.fresh && inflight) return inflight.promise;
  const requestGeneration = ++generation;
  emit({ status: "loading", manifest: state.manifest, error: null });
  const raw = (async (): Promise<AdminManifest> => {
    let res: Response;
    try {
      res = await fetchWithSessionRecovery(
        ADMIN_MANIFEST_PATH,
        { headers: apiHeaders() },
        clientSessionRecoveryOptions({ timeoutMs: HTTP_BUDGETS.prefetch }),
      );
    } catch (cause) {
      const error = new AdminManifestError(
        "http",
        cause instanceof Error ? cause.message : "The admin manifest could not be loaded.",
      );
      throw error;
    }
    if (!res.ok) throw manifestErrorForStatus(res.status);
    let payload: unknown;
    try {
      payload = ((await res.json()) as { data?: unknown }).data;
    } catch {
      throw new AdminManifestError("invalid", "The admin manifest response was not valid JSON.");
    }
    const parsed = adminManifestSchema.safeParse(payload);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new AdminManifestError(
        "invalid",
        `The admin manifest is invalid${issue?.path.length ? ` (${issue.path.join(".")})` : ""}.`,
      );
    }
    if (parsed.data.routes.length === 0) {
      throw new AdminManifestError(
        "empty",
        "No admin routes are published for this account yet. Ask a platform operator to publish the admin manifest.",
      );
    }
    // The manifest contract requires navigation; keep the explicit guard so a malformed producer
    // still fails loudly instead of rendering an empty sidebar.
    requireAdminNavigation(parsed.data);
    // Resolve every menu target before publishing a ready manifest; a dangling link must not be
    // cached as ready and then fail later in the loader (and on every retry).
    adminNavigationView(parsed.data);
    return parsed.data;
  })();
  const request = raw.then(
    (manifest) => {
      if (requestGeneration !== generation) {
        throw new AdminManifestError(
          "stale",
          "This admin manifest response belongs to a session that has since changed.",
        );
      }
      if (inflight?.generation === requestGeneration) inflight = null;
      emit({ status: "ready", manifest, error: null });
      return manifest;
    },
    (cause: unknown) => {
      if (requestGeneration !== generation) {
        // Do not emit: a reset or a newer fresh request owns the store now.
        throw new AdminManifestError(
          "stale",
          "This admin manifest response belongs to a session that has since changed.",
        );
      }
      if (inflight?.generation === requestGeneration) inflight = null;
      const error =
        cause instanceof AdminManifestError
          ? cause
          : new AdminManifestError(
              "http",
              cause instanceof Error ? cause.message : "The admin manifest could not be loaded.",
            );
      emit({ status: "error", manifest: null, error });
      throw error;
    },
  );
  inflight = { generation: requestGeneration, promise: request };
  return request;
}

export interface AdminRouteMatch {
  route: AdminManifestRoute;
  panel: AdminManifestPanel;
  params: Record<string, string>;
  /** Concrete normalized pathname the route matched. */
  pathname: string;
}

export class AdminRouteResolutionError extends Error {
  readonly code: "no-route" | "missing-panel" | "missing-panel-definition";
  constructor(code: "no-route" | "missing-panel" | "missing-panel-definition", message: string) {
    super(message);
    this.name = "AdminRouteResolutionError";
    this.code = code;
  }
}

/**
 * Turn a manifest panel definition into the JSON-render spec the admin renderer consumes.
 * `renderMode:"spec"` is pure validated JSON; `"capability"` must name a code-registered panel
 * implementation (never evaluated as code). An unknown capability is an explicit error.
 */
export function adminPanelSpecForRender(
  panel: AdminManifestPanel,
  access?: AdminPanelCapabilityAccess,
): Spec {
  if (panel.renderMode === "spec") {
    if (!panel.spec) {
      throw new AdminRouteResolutionError(
        "missing-panel-definition",
        `The admin manifest panel '${panel.title}' has no spec.`,
      );
    }
    return assertAdminPanelSpec(panel.spec);
  }
  if (!panel.panelKey) {
    throw new AdminRouteResolutionError(
      "missing-panel-definition",
      `The admin manifest panel '${panel.title}' has no capability key.`,
    );
  }
  const capability = adminPanelCapabilitySpec(
    panel,
    access ?? { route: { surface: "platform" }, grantedPermissions: [] },
  );
  if (!capability) {
    throw new AdminRouteResolutionError(
      "missing-panel-definition",
      `The admin panel capability '${panel.panelKey}' is not registered in this client build.`,
    );
  }
  return assertAdminPanelSpec(capability);
}

export function normalizeAdminPathname(pathname: string): string {
  const withoutQuery = pathname.split("?")[0]?.split("#")[0] ?? "/";
  if (withoutQuery.length > 1 && withoutQuery.endsWith("/"))
    return withoutQuery.replace(/\/+$/, "");
  return withoutQuery || "/";
}

function pathSegments(path: string): string[] {
  return path === "/" ? [] : path.replace(/^\/+/, "").split("/");
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Match one concrete pathname against a route pattern. Patterns come from validated
 * `admin_route` records: literal lowercase segments and `:param` segments only — this is string
 * segment matching, never `new RegExp` over arbitrary record input and never code evaluation.
 * Returns decoded params, or null when the pattern does not match.
 */
export function matchAdminPathPattern(
  pattern: string,
  pathname: string,
): Record<string, string> | null {
  const patternSegments = pathSegments(normalizeAdminPathname(pattern));
  const pathSegmentsValue = pathSegments(normalizeAdminPathname(pathname));
  if (patternSegments.length !== pathSegmentsValue.length) return null;
  const params: Record<string, string> = {};
  for (let index = 0; index < patternSegments.length; index += 1) {
    const patternSegment = patternSegments[index] as string;
    const segment = pathSegmentsValue[index] as string;
    if (patternSegment.startsWith(":")) {
      if (!segment) return null;
      params[patternSegment.slice(1)] = safeDecode(segment);
    } else if (patternSegment !== segment) {
      return null;
    }
  }
  return params;
}

/**
 * Specificity for overlapping patterns (the registry rejects overlapping live routes, but a
 * deterministic order still matters for a defensive client). Literal segments beat parameters,
 * then the longer/more-literal pattern wins; ids break a complete tie. No declaration order is
 * trusted.
 */
function routeSpecificity(route: AdminManifestRoute): readonly [number, number, number, string] {
  const segments = pathSegments(route.path);
  const literalSegments = segments.filter((segment) => !segment.startsWith(":")).length;
  const literalChars = segments
    .filter((segment) => !segment.startsWith(":"))
    .reduce((total, segment) => total + segment.length, 0);
  return [literalSegments, literalChars, route.path.length, route.id];
}

function compareSpecificity(a: AdminManifestRoute, b: AdminManifestRoute): number {
  const left = routeSpecificity(a);
  const right = routeSpecificity(b);
  for (let index = 0; index < 3; index += 1) {
    const delta = (right[index] as number) - (left[index] as number);
    if (delta !== 0) return delta;
  }
  return (left[3] as string) < (right[3] as string) ? -1 : 1;
}

/** Resolve one concrete admin URL to its manifest route + panel. */
export function resolveAdminRoute(manifest: AdminManifest, pathname: string): AdminRouteMatch {
  const concrete = normalizeAdminPathname(pathname);
  const matches: Array<{ route: AdminManifestRoute; params: Record<string, string> }> = [];
  for (const route of manifest.routes) {
    const params = matchAdminPathPattern(route.path, concrete);
    if (params) matches.push({ route, params });
  }
  if (matches.length === 0) {
    throw new AdminRouteResolutionError(
      "no-route",
      "This admin page is not available for your account.",
    );
  }
  matches.sort((left, right) => compareSpecificity(left.route, right.route));
  const winner = matches[0] as { route: AdminManifestRoute; params: Record<string, string> };
  const panel = manifest.panels.find((candidate) => candidate.id === winner.route.panelRef);
  if (!panel) {
    throw new AdminRouteResolutionError(
      "missing-panel",
      "The admin manifest is inconsistent: the route's panel definition is missing.",
    );
  }
  return { route: winner.route, panel, params: winner.params, pathname: concrete };
}

/**
 * Resolved admin navigation view: stable node ids are kept for collapse state and label packs,
 * while link targets resolve to the caller's projected routes. `profile` is the flattened
 * `admin.profile` link list. There is no route-derived fallback: the loader rejects a manifest
 * without navigation.
 */
export interface AdminNavLink {
  kind: "link";
  /** Stable menu node id (label-pack key); never a route id. */
  id: string;
  /** Authored override, else the target route title. */
  label: string;
  href: string;
  icon: string | null;
  /** Target route id; active highlighting and work-queue badge lookups key off this. */
  routeId: string;
  /** Nearest labelled ancestor group, used as the command-palette description. */
  sectionLabel?: string;
}

export interface AdminNavGroup {
  kind: "group";
  /** Stable menu group node id; the sidebar collapse-state key. */
  id: string;
  /** `null` renders the group unlabelled (the primary sidebar list). */
  label: string | null;
  children: AdminNavNode[];
}

export type AdminNavNode = AdminNavGroup | AdminNavLink;

export interface AdminNavigationView {
  /** The resolved `admin.sidebar` tree in manifest projection order. */
  sidebar: AdminNavNode[];
  /** The resolved `admin.profile` links in manifest projection order. */
  profile: AdminNavLink[];
}

/** Stable tenant profile-menu node id from RFC-ADMIN-NAVIGATION-MENUS-AS-CONTENT §5. */
export const ADMIN_PROFILE_ACCOUNT_NODE_ID = "account";

/**
 * Deep-link route patterns resolved from `manifest.routes` by the shell/agents surfaces. These
 * routes stay URL-addressable without being sidebar navigation nodes, so the manifest stays the
 * only authority for whether the caller may open them.
 */
export const ADMIN_AGENT_REVIEW_PATH = "/admin/settings/agents/review";
export const ADMIN_AGENT_RUN_ROUTE_PATH = "/admin/agents/runs/:runId";

/** One projected manifest route by its exact pattern, or null when the caller may not open it. */
export function adminManifestRouteByPath(
  manifest: Pick<AdminManifest, "routes">,
  path: string,
): AdminManifestRoute | null {
  return manifest.routes.find((route) => route.path === path) ?? null;
}

/** The navigation payload or an explicit invalid-manifest error; never an empty-sidebar fallback. */
export function requireAdminNavigation(
  manifest: Pick<AdminManifest, "navigation">,
): AdminManifestNavigation {
  const navigation = manifest.navigation;
  if (!navigation) {
    throw new AdminManifestError(
      "invalid",
      "The admin manifest is invalid (navigation): navigation menus are missing.",
    );
  }
  return navigation;
}

export function findAdminNavigationMenu(
  navigation: AdminManifestNavigation,
  menuId: string,
): AdminNavigationMenu | undefined {
  return navigation.menus.find((menu) => menu.id === menuId);
}

function resolveAdminNavRoute(manifest: AdminManifest, link: MenuLink): AdminManifestRoute {
  const target = link.target;
  if (target.kind !== "adminRoute") {
    throw new AdminManifestError(
      "invalid",
      `The admin manifest navigation link '${link.id}' uses an unsupported target.`,
    );
  }
  const route = manifest.routes.find((candidate) => candidate.id === target.routeId);
  if (!route) {
    throw new AdminManifestError(
      "invalid",
      `The admin manifest navigation link '${link.id}' targets route '${target.routeId}', which is not in the manifest.`,
    );
  }
  return route;
}

function resolveAdminNavLink(
  manifest: AdminManifest,
  link: MenuLink,
  sectionLabel: string | undefined,
): AdminNavLink {
  const route = resolveAdminNavRoute(manifest, link);
  return {
    kind: "link",
    id: link.id,
    label: resolveMenuLinkLabel(link, route.title) ?? route.title,
    href: route.path,
    icon: link.icon ?? null,
    routeId: route.id,
    ...(sectionLabel ? { sectionLabel } : {}),
  };
}

function resolveAdminNavNode(
  manifest: AdminManifest,
  node: MenuNode,
  sectionLabel: string | undefined,
): AdminNavNode | null {
  if (node.kind === "group") {
    const label = node.label ?? null;
    const childSectionLabel = label ?? sectionLabel;
    const children: AdminNavNode[] = [];
    for (const child of node.children) {
      const resolved = resolveAdminNavNode(manifest, child, childSectionLabel);
      if (resolved) children.push(resolved);
    }
    // Server projection already prunes groups with no remaining visible child; stay defensive so
    // a stale/empty group can never render an empty header.
    if (children.length === 0) return null;
    return { kind: "group", id: node.id, label, children };
  }
  return resolveAdminNavLink(manifest, node, sectionLabel);
}

export function flattenAdminNavLinks(nodes: readonly AdminNavNode[]): AdminNavLink[] {
  const links: AdminNavLink[] = [];
  const visit = (node: AdminNavNode): void => {
    if (node.kind === "link") {
      links.push(node);
      return;
    }
    for (const child of node.children) visit(child);
  };
  for (const node of nodes) visit(node);
  return links;
}

/**
 * Resolve `manifest.navigation` against this caller's projected routes. A menu omitted by
 * projection renders nothing for that surface; a manifest without navigation is an explicit error.
 */
export function adminNavigationView(manifest: AdminManifest): AdminNavigationView {
  const navigation = requireAdminNavigation(manifest);
  const sidebarMenu = findAdminNavigationMenu(navigation, ADMIN_SIDEBAR_MENU_ID);
  const profileMenu = findAdminNavigationMenu(navigation, ADMIN_PROFILE_MENU_ID);
  const sidebar: AdminNavNode[] = [];
  for (const node of sidebarMenu?.nodes ?? []) {
    const resolved = resolveAdminNavNode(manifest, node, undefined);
    if (resolved) sidebar.push(resolved);
  }
  const profile: AdminNavLink[] = [];
  for (const node of profileMenu?.nodes ?? []) {
    const resolved = resolveAdminNavNode(manifest, node, undefined);
    if (!resolved) continue;
    if (resolved.kind === "link") profile.push(resolved);
    else profile.push(...flattenAdminNavLinks([resolved]));
  }
  return { sidebar, profile };
}

/** Flat "what you can open" entries for the account page, straight from the sidebar menu. */
export function adminNavLinks(manifest: AdminManifest): AdminNavLink[] {
  return flattenAdminNavLinks(adminNavigationView(manifest).sidebar);
}

/**
 * Which sidebar link lights up for a resolved route? The link whose target route id is the route
 * itself, else the link targeting a route with the same panel, else the longest literal link path
 * that is a segment prefix of the concrete URL. Purely manifest-menu-derived — no route nav flags.
 */
export function activeAdminNavId(
  manifest: AdminManifest,
  match: Pick<AdminRouteMatch, "route" | "pathname">,
): string | null {
  const navigation = adminNavigationView(manifest);
  const sidebarLinks = flattenAdminNavLinks(navigation.sidebar);
  const routeById = new Map(manifest.routes.map((route) => [route.id, route]));
  const direct = sidebarLinks.find((link) => link.routeId === match.route.id);
  if (direct) return direct.routeId;
  // A route that lives only in another menu (for example the profile-only account page) is not a
  // sidebar destination and never highlights a sidebar link.
  if (navigation.profile.some((link) => link.routeId === match.route.id)) return null;
  const samePanel = sidebarLinks.find(
    (link) => routeById.get(link.routeId)?.panelRef === match.route.panelRef,
  );
  if (samePanel) return samePanel.routeId;
  const concreteSegments = pathSegments(match.pathname);
  let best: { routeId: string; pathLength: number } | null = null;
  for (const link of sidebarLinks) {
    const route = routeById.get(link.routeId);
    if (!route || route.path.includes(":")) continue;
    const segments = pathSegments(route.path);
    if (
      segments.length === 0 ||
      segments.length >= concreteSegments.length ||
      !segments.every((segment, index) => segment === concreteSegments[index])
    ) {
      continue;
    }
    if (!best || route.path.length > best.pathLength) {
      best = { routeId: link.routeId, pathLength: route.path.length };
    }
  }
  return best?.routeId ?? null;
}
