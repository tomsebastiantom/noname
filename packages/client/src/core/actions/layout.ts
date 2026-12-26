import {
  fetchAuthSessionStatus,
  PERMISSIONS,
  sessionCanBrowseFolders,
  sessionHasPermission,
} from "../../auth/team-users";
import {
  type LoginBrandingValues,
  loadLoginBrandingSettings,
  saveLoginBrandingSettings,
} from "../../data/login-branding";
import {
  getLayoutForTemplate,
  parseSpecJson,
  publishLayout,
  saveLayout,
  specToJson,
} from "../../documents/layout-entries";
import { formatCollectionId } from "../../lib/collection-id";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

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
};

export type LoginBrandingLoaded = {
  loadedAt: number;
  segment: string;
  values: LoginBrandingValues;
  canPublish: boolean;
};

export const layoutActions = {
  loadLoginBranding: (async (params, setState) => {
    const { segment = "default" } = (params ?? {}) as { segment?: string };

    setState(ADMIN_STATE.loginBranding.loading, true);
    setState(ADMIN_STATE.loginBranding.error, null);

    try {
      const session = await fetchAuthSessionStatus().catch(() => null);
      const canPublish = sessionHasPermission(session, PERMISSIONS.AUTH_MANAGE);
      const values = await loadLoginBrandingSettings();

      const loaded: LoginBrandingLoaded = {
        loadedAt: Date.now(),
        segment,
        values,
        canPublish,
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
      const session = await fetchAuthSessionStatus().catch(() => null);
      const canPublish = sessionHasPermission(session, PERMISSIONS.LAYOUT_PUBLISH);
      const canManageAccess = sessionHasPermission(session, PERMISSIONS.SCOPE_MANAGE);
      const canBrowseFolders = sessionCanBrowseFolders(session);

      // The list workspace owns its paged query locally; this action loads one editor row.
      if (!templateName) {
        setState(ADMIN_STATE.layout.loaded, null);
        return;
      }
      const row = await getLayoutForTemplate(templateName, segment);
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
        canPublish,
        canManageAccess,
        canBrowseFolders,
      };
      setState(ADMIN_STATE.layout.loaded, loaded);
    } catch (err) {
      setState(ADMIN_STATE.layout.error, err instanceof Error ? err.message : String(err));
      setState(ADMIN_STATE.layout.loaded, null);
    } finally {
      setState(ADMIN_STATE.layout.loading, false);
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
    const current = state[ADMIN_STATE.layout.loaded] as LayoutAdminLoaded | null | undefined;
    if (current?.mode === "detail" && current.layoutId === id) {
      setState(ADMIN_STATE.layout.loaded, {
        ...current,
        status: saved.status,
        updatedAt: saved.updatedAt,
      } satisfies LayoutAdminLoaded);
    }
    return saved;
  }) satisfies CatalogActionHandler,

  publishLayoutEntry: (async (params, setState, state) => {
    const { id } = params as { id: string };
    const published = await publishLayout(id);
    const current = state[ADMIN_STATE.layout.loaded] as LayoutAdminLoaded | null | undefined;
    if (current?.mode === "detail" && current.layoutId === id) {
      setState(ADMIN_STATE.layout.loaded, {
        ...current,
        status: published.status,
        updatedAt: published.updatedAt,
      } satisfies LayoutAdminLoaded);
    }
    return published;
  }) satisfies CatalogActionHandler,
};
