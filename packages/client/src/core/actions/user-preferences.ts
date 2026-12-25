import type { PlatformAdminLanguageDto, UserPreferencesStateDto } from "@noname/contracts";
import { invalidateSessionSnapshot } from "../../auth/session-snapshot";
import {
  loadPlatformAdminLanguage as loadPlatformAdminLanguageRequest,
  loadUserPreferences as loadUserPreferencesRequest,
  savePlatformAdminLanguage as savePlatformAdminLanguageRequest,
  saveUserPreferences as saveUserPreferencesRequest,
} from "../../documents/user-preferences";
import { formatApiError } from "../../lib/api";
import { notifyAdminLanguageChanged } from "../../platform/admin-language-refresh";
import { resetAdminManifest } from "../../platform/admin-manifest";
import { clearAdminPanelCache } from "../../platform/admin-panel-prefetch";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

export type UserPreferencesLoaded = UserPreferencesStateDto & { loadedAt: number };
export type PlatformAdminLanguageLoaded = PlatformAdminLanguageDto & { loadedAt: number };

let loadGeneration = 0;
let platformLoadGeneration = 0;

/**
 * Drop every cache derived from the caller's admin labels and ask the page loader to re-resolve the
 * current page. The session snapshot is invalidated too, so a same-tab read cannot re-serve the
 * pre-save authority; the manifest and panel caches are dropped here as well because a caller may
 * not have a loader mounted (unit tests, embedded views). The loader additionally drops the shell
 * and content caches on the event and reloads.
 */
function refreshAdminLabels(): void {
  invalidateSessionSnapshot();
  clearAdminPanelCache();
  resetAdminManifest();
  notifyAdminLanguageChanged();
}

/**
 * Load/save the signed-in caller's own account preferences and the platform fallback.
 *
 * Reads follow the `loadSiteLocales` shape: failures become `$state` and never throw. Writes throw
 * so `useCatalogSubmit` owns pending/error/success; a successful save updates the loaded state
 * (with a new `loadedAt`) and refreshes the caller's labels immediately. A failed save leaves the
 * manifest/caches untouched because nothing changed server-side.
 */
export const userPreferencesActions = {
  loadUserPreferences: (async (_params, setState) => {
    const request = ++loadGeneration;
    setState(ADMIN_STATE.userPreferences.loading, true);
    setState(ADMIN_STATE.userPreferences.error, null);
    try {
      const state = await loadUserPreferencesRequest();
      if (request !== loadGeneration) return;
      setState(ADMIN_STATE.userPreferences.loaded, {
        ...state,
        loadedAt: Date.now(),
      } satisfies UserPreferencesLoaded);
    } catch (err) {
      if (request !== loadGeneration) return;
      setState(ADMIN_STATE.userPreferences.error, formatApiError(err));
      setState(ADMIN_STATE.userPreferences.loaded, null);
    } finally {
      if (request === loadGeneration) setState(ADMIN_STATE.userPreferences.loading, false);
    }
  }) satisfies CatalogActionHandler,

  saveDisplayLanguage: (async (params, setState) => {
    // json-render's `resolveDynamicValue` turns a literal `null` param into `undefined`, so "use
    // platform default" arrives as an absent value; both absent and null mean "clear the preference".
    const raw = (params as { displayLocale?: string | null } | null | undefined)?.displayLocale;
    const displayLocale = typeof raw === "string" && raw.trim() ? raw.trim() : null;
    const request = ++loadGeneration;
    const state = await saveUserPreferencesRequest({ displayLocale });
    if (request !== loadGeneration) return;
    setState(ADMIN_STATE.userPreferences.error, null);
    setState(ADMIN_STATE.userPreferences.loaded, {
      ...state,
      loadedAt: Date.now(),
    } satisfies UserPreferencesLoaded);
    setState(ADMIN_STATE.userPreferences.loading, false);
    refreshAdminLabels();
  }) satisfies CatalogActionHandler,

  loadPlatformAdminLanguage: (async (_params, setState) => {
    const request = ++platformLoadGeneration;
    setState(ADMIN_STATE.platformLanguage.loading, true);
    setState(ADMIN_STATE.platformLanguage.error, null);
    try {
      const state = await loadPlatformAdminLanguageRequest();
      if (request !== platformLoadGeneration) return;
      setState(ADMIN_STATE.platformLanguage.loaded, {
        ...state,
        loadedAt: Date.now(),
      } satisfies PlatformAdminLanguageLoaded);
    } catch (err) {
      if (request !== platformLoadGeneration) return;
      setState(ADMIN_STATE.platformLanguage.error, formatApiError(err));
      setState(ADMIN_STATE.platformLanguage.loaded, null);
    } finally {
      if (request === platformLoadGeneration) {
        setState(ADMIN_STATE.platformLanguage.loading, false);
      }
    }
  }) satisfies CatalogActionHandler,

  savePlatformAdminLanguage: (async (params, setState) => {
    // See `saveDisplayLanguage`: a literal `null` param is dropped by json-render, so absent and
    // null both mean "clear the fallback".
    const raw = (params as { fallbackLocale?: string | null } | null | undefined)?.fallbackLocale;
    const fallbackLocale = typeof raw === "string" && raw.trim() ? raw.trim() : null;
    const request = ++platformLoadGeneration;
    const state = await savePlatformAdminLanguageRequest(fallbackLocale);
    if (request !== platformLoadGeneration) return;
    setState(ADMIN_STATE.platformLanguage.error, null);
    setState(ADMIN_STATE.platformLanguage.loaded, {
      ...state,
      loadedAt: Date.now(),
    } satisfies PlatformAdminLanguageLoaded);
    setState(ADMIN_STATE.platformLanguage.loading, false);
    // The fallback applies to both admin surfaces; refreshing the caller's manifest now makes the
    // platform operator's own labels change immediately (other users refresh on their next load).
    refreshAdminLabels();
  }) satisfies CatalogActionHandler,
};
