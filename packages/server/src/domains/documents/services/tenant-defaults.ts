import { DEFAULT_MISSING_LOCALE_POLICY } from "@noname/documents";
import type { TenantSettingsDTO } from "../../../kernel/documents/ports";
import { DEFAULT_TENANT_AUTH } from "../tenant/auth-config";

/**
 * Defaults for a tenant with no stored settings row.
 *
 * Deliberately **no locale fields**: `locales: []` and `defaultLocale: null` are the honest answers.
 * The old defaults synthesized `en-US`, which made an unconfigured tenant look like an English site
 * and let unrelated writers persist the guess. Public serving refuses a tenant with no explicit
 * default; the creation paths write one explicitly.
 */
export function defaultTenantSettings(): Omit<TenantSettingsDTO, "id" | "orgId"> {
  return {
    slug: null,
    locales: [],
    defaultLocale: null,
    missingLocalePolicy: DEFAULT_MISSING_LOCALE_POLICY,
    seo: {},
    integrations: {},
    auth: { ...DEFAULT_TENANT_AUTH },
    branding: {},
    extensions: [],
    publishableKey: null,
  };
}
