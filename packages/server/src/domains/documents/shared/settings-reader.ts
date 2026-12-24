import type { MissingLocalePolicy } from "@noname/documents";
import type { TenantSettingsStore } from "../../../kernel/documents/ports";

/**
 * How a documents operation reads tenant settings. The domain wires this to the cached
 * `tenantSettings.get`, so every read on a request shares one lookup; the storage fallback exists for
 * tests and for code that genuinely has only a storage handle.
 */
export type SettingsReader = (orgId: string) => Promise<{
  locales?: string[] | null;
  defaultLocale?: string | null;
  missingLocalePolicy?: MissingLocalePolicy | null;
} | null>;

export const storageSettingsReader =
  // One method is all this needs; demanding the 34-method composite here is how the composite used to spread (SRV-CX-02).
    (storage: Pick<TenantSettingsStore, "getTenantSettings">): SettingsReader =>
    (orgId) =>
      storage.getTenantSettings(orgId);
