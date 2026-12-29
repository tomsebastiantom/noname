import { readSessionSnapshot } from "../../auth/session-snapshot";
import { PERMISSIONS, sessionCanBrowseFolders, sessionHasPermission } from "../../auth/team-users";
import {
  type LoginBrandingValues,
  loadLoginBrandingSettings,
  saveLoginBrandingSettings,
} from "../../data/login-branding";
import { listEnabledContentLocales } from "../../documents/content-entries";
import {
  DEFAULT_LAYOUT_SEGMENT,
  getLayoutForTemplate,
  type LayoutRow,
  normalizeLayoutSegment,
  parseSpecJson,
  publishLayout,
  saveLayout,
  specToJson,
} from "../../documents/layout-entries";
import { listRoutesPage } from "../../data/routing-entries";
import { formatApiError } from "../../lib/api";
import { formatCollectionId } from "../../lib/collection-id";
import { ADMIN_STATE } from "../admin-state";
import { readStateValue } from "./llm";
import type { CatalogActionHandler } from "./types";

/** Re-entry guard for page-by-page used-by route loads (same template + cursor). */
const usedByRoutesInFlight = new Set<string>();

export type LayoutAdminUsedByRoute = {
  id: string;
  path: string;
  locale: string;
  status: string;
};

export type LayoutAdminLoaded = {
  mode: "detail";
  loadedAt: number;
  templateName: string;
  segment: string;
  layoutId: string | null;
  status: string;
  updatedAt: string;
  specJson: string;
  contentRef: string;
  folderInput: string;
  canPublish: boolean;
  canManageAccess: boolean;
  canBrowseFolders: boolean;
  sessionUnavailable: boolean;
  /** Routes whose layoutRef is this template (only the default segment is rendered by routes). */
  usedByRoutes: LayoutAdminUsedByRoute[];
  usedByRoutesNextCursor: string | null;
  usedByRoutesError: string | null;
  /** The tenant's default locale, used to build the visual editor URL for a route. */
  defaultLocale: string;
};

export type LoginBrandingLoaded = {
  loadedAt: number;
  segment: string;
  values: LoginBrandingValues;
};

type LayoutAdminPermissions = Pick<
  LayoutAdminLoaded,
  "canPublish" | "canManageAccess" | "canBrowseFolders" | "sessionUnavailable"
>;

/** One session read for the layout editor's writable affordances; a failed read is unknown, never denial. */
async function readLayoutAdminPermissions(fresh = false): Promise<LayoutAdminPermissions> {
  try {
    const session = await readSessionSnapshot({ fresh });
    return {
      canPublish: sessionHasPermission(session, PERMISSIONS.LAYOUT_PUBLISH),
      canManageAccess: sessionHasPermission(session, PERMISSIONS.SCOPE_MANAGE),
      canBrowseFolders: sessionCanBrowseFolders(session),
      sessionUnavailable: false,
    };
  } catch {
    return {
      canPublish: false,
      canManageAccess: false,
      canBrowseFolders: false,
      sessionUnavailable: true,
    };
  }
}

export const layoutActions = {
  loadLoginBranding: (async (params, setState) => {
    const { segment = "default" } = (params ?? {}) as { segment?: string };

    setState(ADMIN_STATE.loginBranding.loading, true);
    setState(ADMIN_STATE.loginBranding.error, null);

    try {
      const values = await loadLoginBrandingSettings();

      const loaded: LoginBrandingLoaded = {
        loadedAt: Date.now(),
        segment,
        values,
      };
      setState(ADMIN_STATE.loginBranding.loaded, loaded);
    } catch (err) {
      setState(ADMIN_STATE.loginBranding.error, err instanceof Error ? err.message : String(err));
      setState(ADMIN_STATE.loginBranding.loaded, null);
    } finally {
      setState(ADMIN_STATE.loginBranding.loading, false);
    }
  }) satisfies CatalogActionHandler,

  saveLoginBranding: (async (params) => {
    const { values } = (params ?? {}) as { values?: LoginBrandingValues };
    if (!values) throw new Error("LOGIN_BRANDING_VALUES_REQUIRED");
    await saveLoginBrandingSettings(values);
  }) satisfies CatalogActionHandler,

  loadLayoutAdmin: (async (params, setState) => {
    const { templateName = "", segment = "default" } = (params ?? {}) as {
      templateName?: string;
      segment?: string;
    };

    setState(ADMIN_STATE.layout.loading, true);
    setState(ADMIN_STATE.layout.error, null);

    try {
      const permissions = await readLayoutAdminPermissions();

      // The list workspace owns its paged query locally; this action loads one editor row.
      if (!templateName) {
        setState(ADMIN_STATE.layout.loaded, null);
        return;
      }
      const row = await getLayoutForTemplate(templateName, segment);
      let usedByRoutes: LayoutAdminUsedByRoute[] = [];
      let usedByRoutesNextCursor: string | null = null;
      let usedByRoutesError: string | null = null;
      if (normalizeLayoutSegment(segment) === DEFAULT_LAYOUT_SEGMENT) {
        try {
          const page = await listRoutesPage({ layoutRef: templateName, limit: 25 });
          usedByRoutes = page.items.map((route) => ({
            id: route.id,
            path: route.data.path,
            locale: route.data.locale,
            status: route.status,
          }));
          usedByRoutesNextCursor = page.nextCursor;
        } catch (error) {
          usedByRoutesError = formatApiError(error);
        }
      }
      let defaultLocale = "";
      try {
        defaultLocale = (await listEnabledContentLocales()).defaultLocale;
      } catch {
        defaultLocale = "";
      }
      const loaded: LayoutAdminLoaded = {
        mode: "detail",
        loadedAt: Date.now(),
        templateName,
        segment,
        layoutId: row?.id ?? null,
        status: row?.status ?? "draft",
        updatedAt: row?.updatedAt ?? "",
        specJson: row ? specToJson(row.data.spec) : "",
        contentRef: row?.data.contentRef ?? "",
        folderInput: formatCollectionId(row?.collectionId),
        usedByRoutes,
        usedByRoutesNextCursor,
        usedByRoutesError,
        defaultLocale,
        ...permissions,
      };
      setState(ADMIN_STATE.layout.loaded, loaded);
    } catch (err) {
      setState(ADMIN_STATE.layout.error, err instanceof Error ? err.message : String(err));
      setState(ADMIN_STATE.layout.loaded, null);
    } finally {
      setState(ADMIN_STATE.layout.loading, false);
    }
  }) satisfies CatalogActionHandler,

  refreshLayoutAdminSession: (async (_params, setState, state) => {
    const current = readStateValue<LayoutAdminLoaded | null | undefined>(
      state,
      ADMIN_STATE.layout.loaded,
    );
    if (current?.mode !== "detail") return;
    setState(ADMIN_STATE.layout.loaded, {
      ...current,
      ...(await readLayoutAdminPermissions(true)),
    } satisfies LayoutAdminLoaded);
  }) satisfies CatalogActionHandler,

  loadLayoutUsedByRoutes: (async (params, setState, state) => {
    const { templateName, cursor } = (params ?? {}) as {
      templateName?: string;
      cursor?: string | null;
    };
    const current = readStateValue<LayoutAdminLoaded | null | undefined>(
      state,
      ADMIN_STATE.layout.loaded,
    );
    if (
      !templateName ||
      current?.mode !== "detail" ||
      current.templateName !== templateName ||
      current.usedByRoutesNextCursor !== (cursor ?? null)
    ) {
      return;
    }
    const lock = `${templateName}:${cursor ?? ""}`;
    if (usedByRoutesInFlight.has(lock)) return;
    usedByRoutesInFlight.add(lock);
    try {
      const page = await listRoutesPage({
        layoutRef: templateName,
        limit: 25,
        ...(cursor ? { cursor } : {}),
      });
      setState(ADMIN_STATE.layout.loaded, {
        ...current,
        usedByRoutes: [
          ...(current.usedByRoutes ?? []),
          ...page.items.map((route) => ({
            id: route.id,
            path: route.data.path,
            locale: route.data.locale,
            status: route.status,
          })),
        ],
        usedByRoutesNextCursor: page.nextCursor,
        usedByRoutesError: null,
      } satisfies LayoutAdminLoaded);
    } catch (error) {
      setState(ADMIN_STATE.layout.loaded, {
        ...current,
        usedByRoutesError: formatApiError(error),
      } satisfies LayoutAdminLoaded);
    } finally {
      usedByRoutesInFlight.delete(lock);
    }
  }) satisfies CatalogActionHandler,

  saveLayoutEntry: (async (params, setState, state) => {
    const { id, specJson, contentRef, collectionId } = params as {
      id: string;
      specJson: string;
      contentRef?: string | null;
      collectionId?: string | null;
    };
    const spec = parseSpecJson(specJson);
    const saved = await saveLayout({ id, spec, contentRef, collectionId });
    const current = readStateValue<LayoutAdminLoaded | null | undefined>(
      state,
      ADMIN_STATE.layout.loaded,
    );
    if (current?.mode === "detail" && current.layoutId === id) {
      setState(ADMIN_STATE.layout.loaded, {
        ...current,
        status: saved.status,
        updatedAt: saved.updatedAt,
      } satisfies LayoutAdminLoaded);
    }
    return saved;
  }) satisfies CatalogActionHandler<LayoutRow>,

  publishLayoutEntry: (async (params, setState, state) => {
    const { id } = params as { id: string };
    const published = await publishLayout(id);
    const current = readStateValue<LayoutAdminLoaded | null | undefined>(
      state,
      ADMIN_STATE.layout.loaded,
    );
    if (current?.mode === "detail" && current.layoutId === id) {
      setState(ADMIN_STATE.layout.loaded, {
        ...current,
        status: published.status,
        updatedAt: published.updatedAt,
      } satisfies LayoutAdminLoaded);
    }
    return published;
  }) satisfies CatalogActionHandler<LayoutRow>,
};
