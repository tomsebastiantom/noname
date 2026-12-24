import type {
  SiteLocaleMigrationRequest,
  SiteLocaleSettingsDto,
  SiteLocaleSettingsUpdate,
} from "@noname/contracts";
import { listEnabledContentLocales } from "../../documents/content-entries";
import {
  loadSiteLocales as loadSiteLocalesRequest,
  migrateDefaultLocale as migrateDefaultLocaleRequest,
  previewDefaultLocale as previewDefaultLocaleRequest,
  saveSiteLocales as saveSiteLocalesRequest,
} from "../../documents/site-locales";
import { ApiFailureError, formatApiError } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

export type SiteLocalesLoaded = SiteLocaleSettingsDto & {
  loadedAt: number;
  /** The org this state belongs to, or null for the caller's own tenant. */
  orgId: string | null;
};

export type RoutingLocalesLoaded = {
  locales: string[];
  defaultLocale: string;
  loadedAt: number;
};

let loadedGeneration = 0;
let previewGeneration = 0;
let routingLocalesGeneration = 0;

function withLoadedAt(settings: SiteLocaleSettingsDto, orgId: string | null): SiteLocalesLoaded {
  return { ...settings, loadedAt: Date.now(), orgId };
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
  loadRoutingLocales: (async (_params, setState) => {
    const request = ++routingLocalesGeneration;
    setState(ADMIN_STATE.routingLocales.loading, true);
    setState(ADMIN_STATE.routingLocales.error, null);
    try {
      const loaded = await listEnabledContentLocales();
      if (request !== routingLocalesGeneration) return;
      setState(ADMIN_STATE.routingLocales.loaded, { ...loaded, loadedAt: Date.now() });
    } catch (err) {
      if (request !== routingLocalesGeneration) return;
      setState(ADMIN_STATE.routingLocales.error, formatApiError(err));
      setState(ADMIN_STATE.routingLocales.loaded, null);
    } finally {
      if (request === routingLocalesGeneration) {
        setState(ADMIN_STATE.routingLocales.loading, false);
      }
    }
  }) satisfies CatalogActionHandler,

  loadSiteLocales: (async (params, setState) => {
    const orgId = orgIdFrom(params);
    const request = ++loadedGeneration;
    ++previewGeneration;
    setState(ADMIN_STATE.siteLocales.loading, true);
    setState(ADMIN_STATE.siteLocales.error, null);
    setState(ADMIN_STATE.siteLocales.preview, null);
    setState(ADMIN_STATE.siteLocales.migrationStale, false);
    try {
      const loaded = withLoadedAt(await loadSiteLocalesRequest(orgId), orgId);
      if (request !== loadedGeneration) return;
      setState(ADMIN_STATE.siteLocales.loaded, loaded);
    } catch (err) {
      if (request !== loadedGeneration) return;
      setState(ADMIN_STATE.siteLocales.error, formatApiError(err));
      setState(ADMIN_STATE.siteLocales.loaded, null);
    } finally {
      if (request === loadedGeneration) setState(ADMIN_STATE.siteLocales.loading, false);
    }
  }) satisfies CatalogActionHandler,

  saveSiteLocales: (async (params, setState) => {
    const { locales, missingLocalePolicy, defaultLocale } = params as {
      locales: string[];
      missingLocalePolicy?: SiteLocaleSettingsUpdate["missingLocalePolicy"];
      /** Initial-set only: omitted for configured tenants, whose default changes through the migration. */
      defaultLocale?: string;
    };
    const orgId = orgIdFrom(params);
    const request = ++loadedGeneration;
    ++previewGeneration;
    const saved = await saveSiteLocalesRequest(
      {
        locales,
        ...(missingLocalePolicy ? { missingLocalePolicy } : {}),
        ...(defaultLocale ? { defaultLocale } : {}),
      },
      orgId,
    );
    if (request !== loadedGeneration) return;
    setState(ADMIN_STATE.siteLocales.loaded, withLoadedAt(saved, orgId));
    setState(ADMIN_STATE.siteLocales.preview, null);
    setState(ADMIN_STATE.siteLocales.migrationStale, false);
    setState(ADMIN_STATE.siteLocales.loading, false);
  }) satisfies CatalogActionHandler,

  previewDefaultLocaleMigration: (async (params, setState) => {
    const { defaultLocale } = params as { defaultLocale: string };
    const request = ++previewGeneration;
    setState(ADMIN_STATE.siteLocales.migrationStale, false);
    setState(ADMIN_STATE.siteLocales.preview, null);
    const preview = await previewDefaultLocaleRequest(defaultLocale, orgIdFrom(params));
    if (request !== previewGeneration) return;
    setState(ADMIN_STATE.siteLocales.preview, preview);
  }) satisfies CatalogActionHandler,

  applyDefaultLocaleMigration: (async (params, setState) => {
    const { defaultLocale, digest } = params as SiteLocaleMigrationRequest;
    const orgId = orgIdFrom(params);
    const request = ++loadedGeneration;
    ++previewGeneration;
    setState(ADMIN_STATE.siteLocales.migrationStale, false);
    try {
      const saved = await migrateDefaultLocaleRequest({ defaultLocale, digest }, orgId);
      if (request !== loadedGeneration) return;
      setState(ADMIN_STATE.siteLocales.loaded, withLoadedAt(saved, orgId));
      setState(ADMIN_STATE.siteLocales.preview, null);
      setState(ADMIN_STATE.siteLocales.loading, false);
    } catch (err) {
      if (request === loadedGeneration && err instanceof ApiFailureError && err.status === 409) {
        setState(ADMIN_STATE.siteLocales.preview, null);
        setState(ADMIN_STATE.siteLocales.migrationStale, true);
      }
      throw err;
    }
  }) satisfies CatalogActionHandler,
};
