import { DEFAULT_MISSING_LOCALE_POLICY } from "@noname/documents";
import type { TenantSettingsDTO } from "../../../kernel/documents/ports";
import { DEFAULT_TENANT_AUTH } from "../tenant/auth-config";
import { DEFAULT_DEFAULT_LOCALE, DEFAULT_LOCALES } from "../tenant/locale-defaults";

export function defaultTenantSettings(): Omit<TenantSettingsDTO, "id" | "orgId"> {
  return {
    slug: null,
    locales: [...DEFAULT_LOCALES],
    defaultLocale: DEFAULT_DEFAULT_LOCALE,
    missingLocalePolicy: DEFAULT_MISSING_LOCALE_POLICY,
    seo: {},
    integrations: {},
    auth: { ...DEFAULT_TENANT_AUTH },
    branding: {},
    extensions: [],
    publishableKey: null,
  };
}
