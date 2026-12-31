import type { Spec } from "@json-render/core";
import type { ComponentRegistry } from "@json-render/react";
import { fetchWithSessionRecovery } from "@noname/auth/session-recovery";
import {
  EDGE_EXPERIENCE_RENDERED_PATH,
  edgeSchemaPath,
  tenantBootstrapSchema,
  tenantPath,
  tenantRouteTable,
} from "@noname/contracts";
import type { ExtensionActionHandlerFactory } from "@noname/extensions";
import { fetchWithTimeout, HTTP_BUDGETS } from "@noname/http";
import { hostShellLabels, layoutEntry } from "@noname/layout-defaults";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import {
  apiHeaders,
  clearSession,
  hasSessionHint,
  LOGIN_EVENT,
  redirectToLoginAfterUnauthorized,
} from "../auth/session";
import { clientSessionRecoveryOptions } from "../auth/session-refresh";
import { invalidateSessionSnapshot, readSessionSnapshot } from "../auth/session-snapshot";
import { type AuthSessionStatus, sessionCanDraft } from "../auth/team-users";
import {
  loadCatalogs,
  manifestFingerprint,
  platformRegistryFor,
  type TenantBootstrap,
} from "../catalog-loader";
import { setPublishableKey } from "../core/publishable-key";
import { ApiAuthError, isAuthError } from "../lib/api";
import { subscribeAdminLabelsChanged } from "./admin-label-refresh";
import { appLocationHref, getAppLocation } from "./app-navigation";
import { appHref, appQueryValue, withAppQuery } from "./app-url-state";
import { adminShellPropsFromSpec, assertAdminPanelSpec } from "./admin-layout";
import {
  ADMIN_AGENT_REVIEW_PATH,
  AdminManifestError,
  type AdminNavigationView,
  activeAdminNavId,
  adminManifestRouteByPath,
  adminNavigationView,
  adminPanelSpecForRender,
  loadAdminManifest,
  resetAdminManifest,
  resolveAdminRoute,
} from "./admin-manifest";
import {
  clearAdminPanelCache,
  getCachedAdminPanel,
  setCachedAdminPanel,
} from "./admin-panel-prefetch";
import { overlayAdminShellLabels } from "./admin-shell-labels";
import {
  getBrowserSessionId,
  initBrowserObservability,
  subscribeFlagLayoutRefresh,
  syncBrowserObservabilityContext,
} from "./browser-observability";
import { platformSurfaceFor, storefrontRegistry } from "./registry";

export type AdminShellProps = Record<string, unknown>;

/**
 * Non-manifest panel responses (the edge `no_access` fallback using `admin_shell`) have no caller
 * navigation. Keep AdminShell strict by passing an explicit empty view at this injection boundary.
 */
const EMPTY_ADMIN_NAVIGATION: AdminNavigationView = { sidebar: [], profile: [] };

/** How the admin shell's required-MFA policy treats the session's factor state. */
export type AdminMfaGate = "allow" | "enroll" | "unknown";

/**
 * `null` is an unverified factor state, not "not enrolled": an admin whose factors read failed must not be sent to
 * enrollment as if they had no factor. The shell fails closed to the security page's unknown/retry state instead.
 */
export function adminMfaGate(
  session: Pick<AuthSessionStatus, "requireMfaForAdmin" | "mfaEnrolled">,
): AdminMfaGate {
  if (!session.requireMfaForAdmin) return "allow";
  if (session.mfaEnrolled === true) return "allow";
  if (session.mfaEnrolled === false) return "enroll";
  return "unknown";
}

/** The wire contract and its render modes come from `@noname/contracts`; this module declares neither. */
import {
  type EdgeSchemaResponse,
  edgeSchemaResponseSchema,
  type LayoutRenderAs,
  layoutSpecSchema,
} from "@noname/contracts";

/** True for the DOMException an aborted fetch rejects with (name is the stable signal; the message is engine-specific). */
export function isAbortError(error: unknown): boolean {
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    return error.name === "AbortError";
  }
  return error instanceof Error && /aborted/i.test(error.message);
}

/** A missing storefront page (the edge answered 404), distinct from an outage or a bad contract. */
export class PageNotFoundError extends Error {
  constructor() {
    super("PAGE_NOT_FOUND");
    this.name = "PageNotFoundError";
  }
}

/**
 * What a failed prefetch should say to a person.
 *
 * Returns null when the caller should show the underlying message (a real HTTP or parse failure carries information); an abort does not, so it is
 * replaced with something actionable.
 */
export function prefetchFailureMessage(error: unknown): string | null {
  if (isAbortError(error)) return hostShellLabels.pageLoadTimeoutMessage;
  return null;
}

/**
 * A stable description of **whose authority** a projected shell belongs to.
 *
 * The admin shell and every panel spec are cached for the SPA lifetime (`adminShellCacheRef`, `adminPanelCache`). The
 * shell is filtered for the session that requested it, so reusing it after a role change serves a nav the caller may no
 * longer use (ADMIN-ACCESS §2.3). Comparing this fingerprint is what makes a cached shell provably *this* session's.
 *
 * Permissions and roles are sorted: the server's array order carries no meaning and must not look like a change.
 */
export function sessionPermissionFingerprint(
  session: AuthSessionStatus | null | undefined,
): string {
  if (!session) return "anonymous";
  const roles = [...(session.roles ?? [])].sort().join(",");
  const permissions = [...(session.permissions ?? [])].sort().join(",");
  return `${session.userId}|${roles}|${permissions}`;
}

/**
 * Whether a panel-load response invalidates the cached shell: 401 means the identity is gone, 403 means this session no
 * longer satisfies a projection rule — both are evidence that the cached nav is stale. A 500 is not.
 */
export function panelLoadInvalidatesAdminCaches(status: number): boolean {
  return status === 401 || status === 403;
}

/**
 * What a panel-spec response means for the cached shell, in one place.
 *
 * Both the first attempt and the one retry after an aborted budget call this, so the two paths cannot disagree: the
 * retry used to check only `res.ok`, which skipped the session reset on a 401 and the shell invalidation on a 403.
 */
export function handlePanelSpecResponse(
  status: number,
  effects: {
    dropCaches: () => void;
    reset: () => void;
    onUnauthorized: () => void;
  },
): void {
  if (status === 401) {
    effects.reset();
    effects.dropCaches();
    effects.onUnauthorized();
    return;
  }
  if (panelLoadInvalidatesAdminCaches(status)) effects.dropCaches();
}

export interface AdminShellRevalidation {
  /** Record a session read; true when a shell cached for the previous authority must be dropped. */
  observe(session: AuthSessionStatus | null): boolean;
  /** Forget the baseline (login/logout): the next observation establishes a new identity. */
  reset(): void;
}

/**
 * Stateful fingerprint comparison for the shell cache.
 *
 * The first observation establishes the baseline and invalidates nothing (nothing is cached yet). A failed read is not
 * evidence that the authority changed — it is not recorded, so a transient `/session` failure cannot throw away a shell
 * that is still correct.
 */
export function createAdminShellRevalidation(): AdminShellRevalidation {
  let previous: string | null = null;
  return {
    observe(session) {
      if (!session) return false;
      const next = sessionPermissionFingerprint(session);
      const changed = previous !== null && previous !== next;
      previous = next;
      return changed;
    },
    reset() {
      previous = null;
    },
  };
}

/** The page-spec endpoint for a tenant, built once so the retry cannot drift from the first attempt. */
function schemaUrl(storeSlug: string, query: string): string {
  return edgeSchemaPath(storeSlug, query);
}

async function fetchTenantBootstrap(
  slug: string,
  headers: HeadersInit,
): Promise<TenantBootstrap | null> {
  try {
    const res = await fetchWithTimeout(
      tenantPath(tenantRouteTable.bootstrap, { id: slug }),
      { headers },
      HTTP_BUDGETS.prefetch,
    );
    if (!res.ok) return null;
    const envelope = (await res.json()) as { data?: unknown };
    const parsed = tenantBootstrapSchema.safeParse(envelope.data);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function redirectTo(
  url: string,
  setLoading: (v: boolean) => void,
  setNavigating: (v: boolean) => void,
): void {
  setLoading(false);
  setNavigating(false);
  window.location.href = url;
}

/** `?previewAudience=<key>` — admin QA override, validated server-side (RFC-PREVIEW-001). */
function previewAudienceFromLocation(): string | null {
  const value = appQueryValue(getAppLocation(), "previewAudience")?.trim();
  return value ? value : null;
}

export interface AppRouteInput {
  storeSlug: string | null;
  pathname: string;
  platformRoute: boolean;
  /** True when the URL is in `/admin`+ and must be resolved from the server manifest only. */
  adminManifest?: boolean;
  template: string;
  adminRoute: boolean;
  editMode: boolean;
}

export interface AppPageLoader {
  spec: Spec | null;
  composeMode: "full" | "panel";
  adminPanelSpec: Spec | null;
  adminBaseShellProps: AdminShellProps | null;
  registry: ComponentRegistry;
  actionHandlerFactories: ExtensionActionHandlerFactory[];
  shellKey: string;
  layoutTemplateName: string;
  pageContentRef: string | null;
  editorShellSpec: Spec | null;
  layoutRenderAs: LayoutRenderAs;
  error: string | null;
  notFound: boolean;
  loading: boolean;
  navigating: boolean;
  /** Server-confirmed preview state (null unless this request was an authorized admin preview). */
  preview: EdgeSchemaResponse["preview"] | null;
  /** `"preview"` when the page was resolved from the preview environment (signed session cookie). */
  previewMode: "preview" | null;
  loadPage: () => void;
}

/** All App data-loading state + catalog/schema fetch + renderAs branching. */
export function useAppPageLoader(input: AppRouteInput): AppPageLoader {
  const { storeSlug, pathname, platformRoute, adminManifest, template, adminRoute, editMode } =
    input;
  const [spec, setSpec] = useState<Spec | null>(null);
  const [composeMode, setComposeMode] = useState<"full" | "panel">("full");
  const [adminPanelSpec, setAdminPanelSpec] = useState<Spec | null>(null);
  const [adminBaseShellProps, setAdminBaseShellProps] = useState<AdminShellProps | null>(null);
  // The first paint is the storefront registry: an anonymous visitor's graph never contains the admin set (CLI-05). A
  // page that needs the admin surface replaces it in the same commit that renders its spec.
  const [registry, setRegistry] = useState<ComponentRegistry>(storefrontRegistry);
  const [actionHandlerFactories, setActionHandlerFactories] = useState<
    ExtensionActionHandlerFactory[]
  >([]);
  const [shellKey, setShellKey] = useState("");
  const [layoutTemplateName, setLayoutTemplateName] = useState("");
  const [pageContentRef, setPageContentRef] = useState<string | null>(null);
  const [editorShellSpec, setEditorShellSpec] = useState<Spec | null>(null);
  const [layoutRenderAs, setLayoutRenderAs] = useState<LayoutRenderAs>("standalone");
  const [preview, setPreview] = useState<EdgeSchemaResponse["preview"] | null>(null);
  const [previewMode, setPreviewMode] = useState<"preview" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loading, setLoading] = useState(true);
  const [navigating, setNavigating] = useState(false);
  const contentRef = useRef<Spec | AdminShellProps | null>(null);
  const loadSeqRef = useRef(0);
  const adminShellCacheRef = useRef<{ shellRef: string; props: AdminShellProps } | null>(null);
  /** The authority the cached shell belongs to; see `createAdminShellRevalidation`. */
  const revalidationRef = useRef(createAdminShellRevalidation());
  const catalogHashRef = useRef<string | null>(null);
  /** Which surface the registry in state was composed for — null until a registry is chosen for a surface. */
  const registrySurfaceRef = useRef<"storefront" | "admin" | null>(null);
  const [, startPanelTransition] = useTransition();

  /**
   * Drop everything derived from a projected shell: the cached shell, the cached panel specs and the reference that made
   * the next load "soft" (so the next load asks the edge for a newly projected shell instead of reusing the old one).
   */
  const dropAdminCaches = useCallback(() => {
    adminShellCacheRef.current = null;
    contentRef.current = null;
    clearAdminPanelCache();
    resetAdminManifest();
  }, []);

  useEffect(() => {
    // A fresh login is a fresh authority. A full navigation normally resets these caches anyway; clearing them here keeps
    // "login/logout invalidates the shell" true even when a login flow lands in the same SPA document.
    const onLogin = () => {
      invalidateSessionSnapshot();
      revalidationRef.current.reset();
      dropAdminCaches();
    };
    window.addEventListener(LOGIN_EVENT, onLogin);
    return () => window.removeEventListener(LOGIN_EVENT, onLogin);
  }, [dropAdminCaches]);

  const loadPage = useCallback(async () => {
    const loadSeq = ++loadSeqRef.current;
    const isStale = () => loadSeq !== loadSeqRef.current;
    // Best-effort telemetry must never gate the page. `initBrowserObservability` first resolves the host org over
    // the network and then waits for the browser SDK's replay recorder (a dynamic rrweb import); awaiting it here made
    // an authenticated admin document sit on `Loading…` without ever issuing its `/session` or schema read when that
    // init was slow or pending. Start it and continue — the SDK syncs the user itself once it is ready.
    void initBrowserObservability();

    if (!storeSlug) {
      setError(hostShellLabels.addressNotStoreError);
      setLoading(false);
      setNavigating(false);
      return;
    }

    if ((adminRoute || editMode) && !hasSessionHint()) {
      // Logged out: no cached shell may survive into the next sign-in.
      revalidationRef.current.reset();
      dropAdminCaches();
      redirectTo(
        appHref("/login", { redirect: appLocationHref(getAppLocation()) }),
        setLoading,
        setNavigating,
      );
      return;
    }

    const softAdminNav = adminRoute && !adminManifest && contentRef.current !== null;
    let adminManifestNeedsFresh = false;

    if ((adminRoute || editMode) && hasSessionHint() && !softAdminNav) {
      try {
        // The same snapshot the admin panels read: one `/session` answer for the page authority and every affordance.
        const session = await readSessionSnapshot();
        // An answer that arrives after a newer navigation must not act: this load's redirects/gates/caches are about a
        // page the person has already left. Without this, a slow session read could redirect the *new* page (AUTH-05's
        // out-of-order surface).
        if (isStale()) return;
        // Establish the authority this shell will be projected for; a later soft nav compares against it.
        if (revalidationRef.current.observe(session) && adminManifest) {
          // A role/permission change invalidates the manifest-derived nav and panels just as it
          // invalidates the projected shell. Re-fetch instead of serving the old authority's nav.
          clearAdminPanelCache();
          resetAdminManifest();
          adminManifestNeedsFresh = true;
        }
        if (editMode && !sessionCanDraft(session)) {
          const target = withAppQuery(getAppLocation(), { edit: null });
          setLoading(false);
          setNavigating(false);
          window.location.replace(appLocationHref(target));
          return;
        }
        const mfaEnrollPath = "/admin/settings/security";
        const needsMfaGate =
          (editMode || pathname.startsWith("/admin")) && !pathname.startsWith(mfaEnrollPath);
        if (needsMfaGate) {
          const gate = adminMfaGate(session);
          if (gate !== "allow") {
            const redirect = appLocationHref(getAppLocation());
            const destination =
              gate === "enroll"
                ? appHref(mfaEnrollPath, { redirect, mfaRequired: "1" })
                : appHref(mfaEnrollPath, { redirect });
            redirectTo(destination, setLoading, setNavigating);
            return;
          }
        }
      } catch (err) {
        if (isStale()) return;
        if (editMode && isAuthError(err)) {
          clearSession();
          invalidateSessionSnapshot();
          redirectTo(
            appHref("/login", { redirect: appLocationHref(getAppLocation()) }),
            setLoading,
            setNavigating,
          );
          return;
        }
        // Session check failed — still load page; API calls will 401 if needed.
      }
    } else if (softAdminNav && hasSessionHint()) {
      // A cached shell is reused for this navigation, so it must still belong to this session. One read, off the render
      // path: when the fingerprint changed (a role was granted or revoked while the tab was open) the cache is dropped
      // and the page is re-resolved, instead of serving a nav the caller may no longer use. An unchanged fingerprint
      // does nothing, so this cannot loop. `fresh` is deliberate: this IS the revalidation, so the short TTL must not
      // hide a role change on in-document navigation; a concurrent panel read still joins this one request.
      void readSessionSnapshot({ fresh: true })
        .then((session) => {
          if (isStale()) return;
          if (!revalidationRef.current.observe(session)) return;
          dropAdminCaches();
          void loadPage();
        })
        .catch(() => undefined);
    }

    if (softAdminNav) {
      const cachedPanel = getCachedAdminPanel(template);
      if (cachedPanel) {
        startPanelTransition(() => {
          setAdminPanelSpec(cachedPanel);
          setShellKey(template);
        });
      }
    } else if (contentRef.current !== null) {
      setNavigating(true);
    } else {
      setLoading(true);
    }
    setError(null);
    setNotFound(false);

    const headers = apiHeaders();

    // Admin pages are rendered from the signed-in caller's server manifest. There is no static
    // admin route/panel fallback and no per-template edge schema read: a missing, empty or invalid
    // manifest, an unmatched URL and an unregistered capability are explicit errors.
    if (adminManifest) {
      try {
        const manifest = await loadAdminManifest({ fresh: adminManifestNeedsFresh });
        if (isStale()) return;
        const match = resolveAdminRoute(manifest, pathname);
        const panelSpec = adminPanelSpecForRender(match.panel, {
          route: match.route,
          grantedPermissions: manifest.permissions ?? [],
        });
        const shellEntry = layoutEntry("admin_shell");
        const baseShellProps = shellEntry
          ? adminShellPropsFromSpec(shellEntry.spec as unknown as Spec)
          : null;
        if (!baseShellProps) throw new Error(hostShellLabels.noLayoutSpecError);
        const shellProps: AdminShellProps = {
          // Resolved admin-UI shell labels from the manifest (base shell labels + effective pack
          // overrides). An older server/fixture without `shell` keeps the base shell labels.
          ...overlayAdminShellLabels(baseShellProps, manifest.shell),
          activeNav: activeAdminNavId(manifest, match) ?? "",
          navigation: adminNavigationView(manifest),
          platformConsole: manifest.orgType === "platform",
          // The review queue is a URL-addressable route, not a sidebar node: resolve it from the
          // caller's projected routes and let the shell hide its entry when it is absent.
          reviewHref: adminManifestRouteByPath(manifest, ADMIN_AGENT_REVIEW_PATH)?.path ?? null,
        };

        const bootstrap = await fetchTenantBootstrap(storeSlug, headers);
        if (isStale()) return;
        if (bootstrap) {
          setPublishableKey(bootstrap.publishableKey ?? null);
          catalogHashRef.current = manifestFingerprint(bootstrap);
          const loaded = await loadCatalogs(bootstrap, "admin");
          if (isStale()) return;
          setRegistry(loaded.registry);
          setActionHandlerFactories(loaded.actionHandlerFactories);
          registrySurfaceRef.current = "admin";
        } else if (registrySurfaceRef.current !== "admin") {
          const adminRegistry = await platformRegistryFor("admin");
          if (isStale()) return;
          setRegistry(adminRegistry);
          registrySurfaceRef.current = "admin";
        }

        adminShellCacheRef.current = { shellRef: "admin_shell", props: shellProps };
        setCachedAdminPanel(match.panel.id, panelSpec);
        setLayoutTemplateName(match.panel.id);
        setPageContentRef(null);
        setLayoutRenderAs("panel");
        setPreview(null);
        setPreviewMode(null);
        setEditorShellSpec(null);
        startPanelTransition(() => {
          setComposeMode("panel");
          setAdminBaseShellProps(shellProps);
          setAdminPanelSpec(panelSpec);
          setSpec(null);
          setShellKey(`${match.panel.id}:${match.route.id}`);
          contentRef.current = shellProps;
        });
        setLoading(false);
        setNavigating(false);
        return;
      } catch (err) {
        if (isStale()) return;
        if (err instanceof AdminManifestError && err.code === "stale") {
          // A reset or a newer manifest request owns the store; that request will settle the page.
          return;
        }
        if (err instanceof AdminManifestError && err.code === "unauthorized") {
          clearAdminPanelCache();
          adminShellCacheRef.current = null;
          contentRef.current = null;
          setAdminBaseShellProps(null);
          setAdminPanelSpec(null);
          setSpec(null);
          setComposeMode("full");
          setShellKey("");
          clearSession();
          invalidateSessionSnapshot();
          resetAdminManifest();
          redirectToLoginAfterUnauthorized();
          return;
        }
        // No stale panel may stay mounted under the explicit error: a moved/deleted/missing route
        // or an invalid manifest must render only the unavailable/error state.
        clearAdminPanelCache();
        adminShellCacheRef.current = null;
        contentRef.current = null;
        setAdminBaseShellProps(null);
        setAdminPanelSpec(null);
        setSpec(null);
        setComposeMode("full");
        setShellKey("");
        setEditorShellSpec(null);
        setError(prefetchFailureMessage(err) ?? (err instanceof Error ? err.message : String(err)));
        setLoading(false);
        setNavigating(false);
        return;
      }
    }

    const manifestPromise = fetchTenantBootstrap(storeSlug, headers).then((manifest) => {
      // A boot document that arrives after a newer navigation describes a document this load no longer owns: caching
      // its fingerprint (or its publishable key) would make the newer navigation's cache comparison wrong.
      if (!manifest || isStale()) return null;
      // The boot document carries the public key; keep it in memory for anonymous calls so a
      // rotation is picked up on the next page load instead of living in sessionStorage forever.
      setPublishableKey(manifest.publishableKey ?? null);
      const hash = manifestFingerprint(manifest);
      const previousHash = catalogHashRef.current;
      catalogHashRef.current = hash;
      if (softAdminNav && previousHash === hash) {
        return null;
      }
      return manifest;
    });

    const schemaParams = new URLSearchParams();
    if (platformRoute) schemaParams.set("template", template);
    else schemaParams.set("url", pathname);
    if (editMode && !platformRoute) schemaParams.set("edit", "true");
    // Admin QA override (RFC-PREVIEW-001). The server authorizes the caller; a non-admin request is
    // rejected with 403 below rather than silently rendering the default.
    const previewAudience = previewAudienceFromLocation();
    if (previewAudience && !editMode && !platformRoute) {
      schemaParams.set("previewAudience", previewAudience);
    }
    const schemaQuery = schemaParams.toString();
    const schemaHeaders = new Headers(headers);
    const sessionId = getBrowserSessionId();
    if (sessionId) schemaHeaders.set("x-session-id", sessionId);

    // One rule for both attempts — the first fetch and the once-retried aborted one; see `handlePanelSpecResponse`.
    // A response that belongs to a navigation the person already left must not touch the newer navigation's caches or
    // sign them out: the status is about the old page. Only the current load may act on it.
    const onSpecResponse = (status: number) => {
      if (isStale()) return;
      handlePanelSpecResponse(status, {
        dropCaches: dropAdminCaches,
        reset: () => revalidationRef.current.reset(),
        onUnauthorized: redirectToLoginAfterUnauthorized,
      });
    };

    const specPromise = fetchWithSessionRecovery(
      schemaUrl(storeSlug, schemaQuery),
      { headers: schemaHeaders },
      clientSessionRecoveryOptions({ timeoutMs: HTTP_BUDGETS.prefetch }),
    ).then(async (res) => {
      onSpecResponse(res.status);
      if (res.status === 401) throw new ApiAuthError();
      if (res.status === 404) throw new PageNotFoundError();
      if (!res.ok) {
        throw new Error(
          res.status === 403 && previewAudience
            ? hostShellLabels.previewRequiresAdminError
            : `HTTP ${res.status}`,
        );
      }
      // Parse at the boundary: a drifted server payload fails here with the path, not as undefined later.
      return edgeSchemaResponseSchema.parse(((await res.json()) as { data?: unknown }).data);
    });

    try {
      const [manifest, body] = await Promise.all([
        manifestPromise,
        // A prefetch that ran out of budget is retried once: the edge being slow once is not the page being broken.
        specPromise.catch((error: unknown) => {
          if (!isAbortError(error)) throw error;
          return fetchWithSessionRecovery(
            schemaUrl(storeSlug, schemaQuery),
            { headers: schemaHeaders },
            clientSessionRecoveryOptions({ timeoutMs: HTTP_BUDGETS.prefetch }),
          ).then(async (res) => {
            // Same 401/403 handling as the first attempt: the retry is a second chance at the fetch, not a different
            // contract.
            onSpecResponse(res.status);
            if (res.status === 401) throw new ApiAuthError();
            if (res.status === 404) throw new PageNotFoundError();
            if (!res.ok) {
              throw new Error(
                res.status === 403 && previewAudience
                  ? hostShellLabels.previewRequiresAdminError
                  : `HTTP ${res.status}`,
              );
            }
            return edgeSchemaResponseSchema.parse(((await res.json()) as { data?: unknown }).data);
          });
        }),
      ]);
      if (isStale()) return;

      if (body.redirect) {
        const target = new URL(body.redirect.to, window.location.origin);
        if (!target.search) target.search = getAppLocation().search;
        window.location.replace(`${target.pathname}${target.search}${target.hash}`);
        return;
      }

      if (!body.layout) throw new Error(hostShellLabels.noLayoutSpecError);
      // The write gates validate the full spec and component vocabulary. The browser repeats the shape check so a
      // legacy or otherwise broken row is refused visibly instead of being handed to the renderer as a blank page.
      const parsedLayout = layoutSpecSchema.safeParse(body.layout);
      if (!parsedLayout.success) {
        const issues = parsedLayout.error.issues
          .slice(0, 5)
          .map((issue) => `${issue.path.join(".") || "spec"}: ${issue.message}`)
          .join("; ");
        throw new Error(hostShellLabels.invalidLayoutSpecError.replace("{issues}", issues));
      }
      if (!Object.hasOwn(parsedLayout.data.elements, parsedLayout.data.root)) {
        throw new Error(
          hostShellLabels.invalidLayoutSpecError.replace(
            "{issues}",
            `root "${parsedLayout.data.root}" is not in elements`,
          ),
        );
      }
      const tree = parsedLayout.data as Spec;
      // Initial state for list-driven layouts: the edge supplies a bounded `state` so a repeat has something to iterate on the first paint (SRV-C-03).
      if (body.state) tree.state = body.state;
      setPreview(body.preview);
      setPreviewMode(body.previewMode);

      const renderAs = body.renderAs;
      // Which registry this render needs, before anything renders: the spec is committed together with it below (CLI-05).
      const surface = platformSurfaceFor({
        authenticated: adminRoute,
        editing: editMode,
        renderAs,
      });

      if (manifest) {
        const loaded = await loadCatalogs(manifest, surface);
        if (isStale()) return;
        setRegistry(loaded.registry);
        setActionHandlerFactories(loaded.actionHandlerFactories);
        registrySurfaceRef.current = surface;
      } else if (registrySurfaceRef.current !== surface) {
        // No bootstrap (or the manifest was skipped and the surface changed): still give the surface its platform
        // components. A skipped manifest means nothing changed, so the merged registry — extensions included — stands.
        const fallbackRegistry = await platformRegistryFor(surface);
        if (isStale()) return;
        setRegistry(fallbackRegistry);
        registrySurfaceRef.current = surface;
      }

      const resolvedTemplateName = body.templateName ?? template;
      setLayoutTemplateName(resolvedTemplateName);
      setPageContentRef(body.contentRef);
      setLayoutRenderAs(renderAs);

      if (renderAs === "editor") {
        const shellTree = body.shell as Spec | null;
        const shellRef = body.shellRef;
        if (!shellTree || !shellRef) {
          throw new Error(hostShellLabels.editorLayoutMissingShellError);
        }

        adminShellCacheRef.current = null;
        clearAdminPanelCache();
        setComposeMode("full");
        setAdminBaseShellProps(null);
        setAdminPanelSpec(null);
        setEditorShellSpec(shellTree);
        setSpec(tree);
        setShellKey(`${template}:${pathname}:edit`);
        contentRef.current = tree;
      } else if (renderAs === "panel") {
        const shellTree = body.shell as Spec | null;
        const shellRef = body.shellRef;
        if (!shellTree || !shellRef) {
          throw new Error(hostShellLabels.panelLayoutMissingShellError);
        }

        const panelSpec = assertAdminPanelSpec(tree);
        const resolvedShellProps =
          adminShellCacheRef.current?.shellRef === shellRef
            ? adminShellCacheRef.current.props
            : adminShellPropsFromSpec(shellTree);
        if (!resolvedShellProps) {
          throw new Error(
            hostShellLabels.shellLayoutMissingAdminShellTemplate.replace("{shellRef}", shellRef),
          );
        }
        const baseShellProps: AdminShellProps = {
          ...resolvedShellProps,
          navigation: EMPTY_ADMIN_NAVIGATION,
        };

        if (adminShellCacheRef.current?.shellRef !== shellRef) {
          adminShellCacheRef.current = { shellRef, props: baseShellProps };
        }

        setCachedAdminPanel(template, panelSpec);
        startPanelTransition(() => {
          setComposeMode("panel");
          setAdminBaseShellProps(baseShellProps);
          setAdminPanelSpec(panelSpec);
          setSpec(null);
          setShellKey(template);
          contentRef.current = baseShellProps;
          setEditorShellSpec(null);
        });
      } else {
        adminShellCacheRef.current = null;
        clearAdminPanelCache();
        setComposeMode("full");
        setAdminBaseShellProps(null);
        setAdminPanelSpec(null);
        setEditorShellSpec(null);
        setSpec(tree);
        setShellKey(`${template}:${pathname}`);
        contentRef.current = tree;
      }

      const experience = body.experience;
      const requestContext = body.requestContext;
      // Either preview kind tags the session: an audience QA override or a preview-environment session.
      const preview = Boolean(body.preview) || body.previewMode === "preview";
      void syncBrowserObservabilityContext(
        {
          schemaId: experience?.schemaId ?? null,
          variantId: experience?.variantId ?? null,
          audienceKey: experience?.audienceKey ?? null,
          audienceDefinitionVersion: experience?.audienceDefinitionVersion ?? null,
          bindingId: experience?.bindingId ?? null,
          bindingVersion: experience?.bindingVersion ?? null,
          decisionId: experience?.decisionId ?? null,
          pageKey: requestContext?.pageKey ?? null,
          locale: requestContext?.locale ?? null,
          // Server-confirmed truth, not the URL: an editor-lane or rejected preview returns null.
          preview,
        },
        body.flags,
        { preview },
      );

      if (experience?.decisionId && sessionId && !editMode) {
        const renderHeaders = new Headers(schemaHeaders);
        renderHeaders.set("Content-Type", "application/json");
        window.requestAnimationFrame(() => {
          void fetchWithSessionRecovery(
            EDGE_EXPERIENCE_RENDERED_PATH,
            {
              method: "POST",
              headers: renderHeaders,
              body: JSON.stringify({ decisionId: experience.decisionId }),
            },
            clientSessionRecoveryOptions({ timeoutMs: 5_000 }),
          ).catch(() => undefined);
        });
      }
    } catch (err) {
      if (isStale()) return;
      if (err instanceof PageNotFoundError) {
        setNotFound(true);
        setError(null);
      } else {
        setError(prefetchFailureMessage(err) ?? (err instanceof Error ? err.message : String(err)));
      }
    } finally {
      if (!isStale()) {
        setLoading(false);
        setNavigating(false);
      }
    }
  }, [
    storeSlug,
    template,
    adminRoute,
    adminManifest,
    editMode,
    platformRoute,
    pathname,
    dropAdminCaches,
  ]);

  useEffect(() => {
    if (layoutRenderAs === "editor") {
      void import("../editor");
    }
  }, [layoutRenderAs]);

  useEffect(() => {
    return subscribeFlagLayoutRefresh(() => {
      void loadPage();
    });
  }, [loadPage]);

  useEffect(() => {
    // Saving an admin-UI language preference or the platform fallback drops the manifest/panel
    // caches and emits this event. The loader owns the shell/content caches and the reload, so it
    // forgets the shared session snapshot, drops its caches and re-resolves the current page — the
    // shell, sidebar and panel labels refresh immediately without a browser reload.
    return subscribeAdminLabelsChanged(() => {
      invalidateSessionSnapshot();
      dropAdminCaches();
      void loadPage();
    });
  }, [dropAdminCaches, loadPage]);

  // Stable caller: main.tsx runs loadPage in a useEffect keyed on this identity.
  // Returning an inline wrapper would recreate it every render and refetch forever.
  const reloadPage = useCallback(() => void loadPage(), [loadPage]);

  return {
    spec,
    composeMode,
    adminPanelSpec,
    adminBaseShellProps,
    registry,
    actionHandlerFactories,
    shellKey,
    layoutTemplateName,
    pageContentRef,
    editorShellSpec,
    layoutRenderAs,
    error,
    notFound,
    loading,
    navigating,
    preview,
    previewMode,
    loadPage: reloadPage,
  };
}
