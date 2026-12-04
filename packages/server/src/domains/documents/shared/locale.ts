import type { TenantSettingsStore } from "../../../kernel/documents/ports";
import { DEFAULT_DEFAULT_LOCALE, DEFAULT_LOCALES } from "../services/constants";
import { type SettingsReader, storageSettingsReader } from "./settings-reader";

export {
  labelFromContentData,
  pickLocalizedValue,
} from "@noname/documents";

export async function resolveTenantLocales(
  storage: Pick<TenantSettingsStore, "getTenantSettings">,
  orgId: string,
  readSettings: SettingsReader = storageSettingsReader(storage),
): Promise<{ locales: string[]; defaultLocale: string }> {
  const ts = await readSettings(orgId);
  return {
    locales: ts?.locales ?? DEFAULT_LOCALES,
    defaultLocale: ts?.defaultLocale ?? DEFAULT_DEFAULT_LOCALE,
  };
}
