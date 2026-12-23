import type {
  SiteLocaleMigrationRequest,
  SiteLocaleSettingsDto,
  SiteLocaleSettingsUpdate,
} from "@noname/contracts";
import {
  loadSiteLocales as loadSiteLocalesRequest,
  migrateDefaultLocale as migrateDefaultLocaleRequest,
  previewDefaultLocale as previewDefaultLocaleRequest,
  saveSiteLocales as saveSiteLocalesRequest,
} from "../../documents/site-locales";
import { ApiFailureError, formatApiError } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

export type SiteLocalesLoaded = SiteLocaleSettingsDto & { loadedAt: number };

function withLoadedAt(settings: SiteLocaleSettingsDto): SiteLocalesLoaded {
  return { ...settings, loadedAt: Date.now() };
}

/** The platform console binds the org; the org panel sends no org id. */
function orgIdFrom(params: unknown): string | null {
  const value = (params as { orgId?: string | null } | null | undefined)?.orgId;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Load, save, preview and apply locale settings through the catalog.
 *
 * The load handler follows `loadAuthSettings` (failures become `$state`); writes throw so
 * `useCatalogSubmit` owns pending/error/success. A 409 on apply is the stale-preview refusal and is
 * mirrored to `$state` so the panel can show the reviewed-copy notice instead of the server wording.
 */
export const siteLocaleActions = {
  loadSiteLocales: (async (params, setState) => {
    const orgId = orgIdFrom(params);
    setState(ADMIN_STATE.siteLocales.loading, true);
    setState(ADMIN_STATE.siteLocales.error, null);
    setState(ADMIN_STATE.siteLocales.preview, null);
    setState(ADMIN_STATE.siteLocales.migrationStale, false);
    try {
      const loaded = withLoadedAt(await loadSiteLocalesRequest(orgId));
      setState(ADMIN_STATE.siteLocales.loaded, loaded);
    } catch (err) {
      setState(ADMIN_STATE.siteLocales.error, formatApiError(err));
      setState(ADMIN_STATE.siteLocales.loaded, null);
    } finally {
      setState(ADMIN_STATE.siteLocales.loading, false);
    }
  }) satisfies CatalogActionHandler,

  saveSiteLocales: (async (params, setState) => {
    const { locales, missingLocalePolicy } = params as {
      locales: string[];
      missingLocalePolicy: SiteLocaleSettingsUpdate["missingLocalePolicy"];
    };
    const saved = await saveSiteLocalesRequest(
      missingLocalePolicy ? { locales, missingLocalePolicy } : { locales },
      orgIdFrom(params),
    );
    setState(ADMIN_STATE.siteLocales.loaded, withLoadedAt(saved));
    setState(ADMIN_STATE.siteLocales.preview, null);
    setState(ADMIN_STATE.siteLocales.migrationStale, false);
  }) satisfies CatalogActionHandler,

  previewDefaultLocaleMigration: (async (params, setState) => {
    const { defaultLocale } = params as { defaultLocale: string };
    setState(ADMIN_STATE.siteLocales.migrationStale, false);
    setState(ADMIN_STATE.siteLocales.preview, null);
    const preview = await previewDefaultLocaleRequest(defaultLocale, orgIdFrom(params));
    setState(ADMIN_STATE.siteLocales.preview, preview);
  }) satisfies CatalogActionHandler,

  applyDefaultLocaleMigration: (async (params, setState) => {
    const { defaultLocale, digest } = params as SiteLocaleMigrationRequest;
    setState(ADMIN_STATE.siteLocales.migrationStale, false);
    try {
      const saved = await migrateDefaultLocaleRequest({ defaultLocale, digest }, orgIdFrom(params));
      setState(ADMIN_STATE.siteLocales.loaded, withLoadedAt(saved));
      setState(ADMIN_STATE.siteLocales.preview, null);
    } catch (err) {
      if (err instanceof ApiFailureError && err.status === 409) {
        setState(ADMIN_STATE.siteLocales.migrationStale, true);
      }
      throw err;
    }
  }) satisfies CatalogActionHandler,
};
