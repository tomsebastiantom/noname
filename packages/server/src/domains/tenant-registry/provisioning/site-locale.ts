import type { SiteLocaleSettingsService } from "../../../kernel/documents/ports";
import { ContractError, ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import type { SiteLocaleInitializerPort } from "./service";

/**
 * The `site_locale` step's adapter onto the documents locale service.
 *
 * One settings upsert writes the tenant's public slug (only when the document has none) and the
 * explicit site default (only when none is configured), preserving the stored missing-locale policy
 * and any existing slug/default. That is what makes a new tenant resolvable by hostname *and*
 * servable: provisioning used to write only the directory row, so the console showed a slug while
 * `tenant_settings.slug` stayed null — `/api/tenants/resolve/:slug` and the worker could not find the
 * tenant, and the first-admin login link had no host to resolve.
 *
 * The adapter lives in the domain (not the route) so the same wiring is exercised by the DB-gated
 * integration tests and by unit tests for its legacy/retry branches.
 */
export function createSiteLocaleInitializer(
  siteLocales: SiteLocaleSettingsService,
): SiteLocaleInitializerPort {
  return async (orgId, { defaultLocale, slug }) => {
    let requestedDefault = defaultLocale;
    if (requestedDefault === null) {
      // Legacy/backfilled record: only an explicit default already stored can make it ready. The
      // explicit default is passed back through `initialize` so a missing slug is healed in the same
      // path without touching the configured default.
      const current = await siteLocales.read(orgId);
      if (!current.defaultLocale) {
        throw new ServiceUnavailableError(
          "the provisioning record has no stored site default and none is configured; initialize the site default before it can become ready",
        );
      }
      requestedDefault = current.defaultLocale;
    }

    const result = await siteLocales.initialize(
      orgId,
      {
        defaultLocale: requestedDefault,
        ...(slug ? { slug } : {}),
      },
      // The run claims the absent slug through the site-domain chain; the audit row records the
      // provisioning service as the actor and `via: "platform"`.
      { actorId: "tenant-provisioning", actorType: "service", via: "platform" },
    );
    const settled = result.settings.defaultLocale;
    if (!settled) {
      throw new ContractError("site default initialization", [
        "returned no explicit default locale",
      ]);
    }
    if (!result.slug) {
      throw new ContractError("site initialization", [
        "no site slug was stored in tenant settings; the tenant would be unresolvable by hostname",
      ]);
    }
    return { defaultLocale: settled, initialized: result.initialized, slug: result.slug };
  };
}
