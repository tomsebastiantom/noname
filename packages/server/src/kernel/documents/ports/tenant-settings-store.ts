import type { Database } from "../../../drizzle";
import type { TenantSettingsDTO } from "./tenant";
import type { TenantSettingsUpsert } from "./tenant-service";

/** The transaction a settings write can hand to an atomic side effect (the auth audit outbox). */
export type TenantSettingsExecutor = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type TenantSettingsAudit = (executor: TenantSettingsExecutor) => Promise<void>;

/**
 * A tenant's settings singleton (`tenant_settings` document, key `default`) and the two reverse
 * lookups that resolve an org from a field *inside* those settings.
 *
 * The reverse lookups look like org lookups, but what they read is this aggregate: "which tenant
 * claims this store slug / this integration connection". Putting them anywhere else would put the
 * knowledge of where settings are stored into the boot path.
 */
export interface TenantSettingsStore {
  getTenantSettings(orgId: string): Promise<TenantSettingsDTO | null>;
  findOrgIdByStoreSlug(slug: string): Promise<string | null>;
  findOrgIdByOAuthConnectionId(connectionId: string): Promise<string | null>;
  upsertTenantSettings(
    orgId: string,
    data: TenantSettingsUpsert,
    audit?: TenantSettingsAudit,
  ): Promise<TenantSettingsDTO>;
}
