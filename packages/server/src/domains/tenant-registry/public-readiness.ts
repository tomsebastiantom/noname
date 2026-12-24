import { resolveConfiguredSiteLocales } from "@noname/documents";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import type { PublicSiteReadiness, TenantDirectoryStore } from "./ports";

/**
 * The public readiness authority — one implementation shared by every public serving path.
 *
 * The rule is deliberately the same everywhere: a tenant is servable only when the directory says it
 * is `active`, not excluded and `provisioningState === "ready"`, **and** its settings hold an explicit
 * canonical default locale that is included in the stored locale list. Nothing is inferred from an
 * absent settings row or a synthesized `en-US`: a tenant with no explicit default is not served.
 *
 * Exemptions live at the callers where they belong (platform org, login/signup/no_access/account
 * templates, preview/edit). The platform org also answers ready here so any caller that asks about it
 * gets the same answer instead of a directory-row accident.
 */
export function createPublicSiteReadiness(deps: {
  directory: Pick<TenantDirectoryStore, "get">;
  tenantSettings: Pick<TenantSettingsService, "get" | "getFresh">;
  platformOrgId?: string | null;
}): PublicSiteReadiness {
  return {
    async status(orgId) {
      const platformOrgId = deps.platformOrgId ?? process.env.PLATFORM_ORG_ID?.trim() ?? null;
      if (platformOrgId && orgId === platformOrgId) return { ready: true };

      const entry = await deps.directory.get(orgId);
      if (!entry) return { ready: false, reason: "missing" };
      if (entry.isPlatform) return { ready: true };
      if (entry.status !== "active") return { ready: false, reason: "inactive" };
      if (entry.excludedReason) return { ready: false, reason: "excluded" };
      if (entry.provisioningState !== "ready") return { ready: false, reason: "not_ready" };

      // Fresh read on purpose: a cached "no default" must not hide the default provisioning or
      // initial-set just wrote (the settings cache is 30 s; readiness must answer the current row).
      const read = deps.tenantSettings.getFresh ?? deps.tenantSettings.get;
      const settings = await read(orgId);
      // The service returns defaults for a missing row; `settings ?? {}` keeps a bare store fake honest.
      const configured = resolveConfiguredSiteLocales(settings ?? {});
      if (!configured.defaultLocale) return { ready: false, reason: "no_default" };
      return { ready: true };
    },
  };
}
