import { resolveSiteLocaleConfig, type SiteLocaleConfig } from "@noname/documents";
import type { TenantSettingsStore } from "../../../kernel/documents/ports";
import { type SettingsReader, storageSettingsReader } from "./settings-reader";

export {
  baseLocaleOf,
  labelFromContentData,
  pickLocalizedValue,
} from "@noname/documents";

export async function resolveTenantLocales(
  storage: Pick<TenantSettingsStore, "getTenantSettings">,
  orgId: string,
  readSettings: SettingsReader = storageSettingsReader(storage),
): Promise<SiteLocaleConfig> {
  const ts = await readSettings(orgId);
  return resolveSiteLocaleConfig(ts ?? {});
}
