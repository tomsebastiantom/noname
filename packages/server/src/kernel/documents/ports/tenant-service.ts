import type { TenantSettingsAudit } from "./tenant-settings-store";
import type { TenantBrandingConfig, TenantSettingsDTO } from "./tenant";

export type TenantSettingsUpsert = Omit<
  TenantSettingsDTO,
  "id" | "orgId" | "publishableKey" | "branding" | "extensions" | "slug"
> & {
  /**
   * Omitted by every writer except the site-domain service.
   *
   * A writer that read the document before a rename and then re-upserted the whole row used to carry
   * the old slug back — the branding write landed `slug:old` after the rename had purged it, with no
   * audit and no purge. Omitting the field is now the contract for "not mine to write": the store
   * preserves the stored slug, so an unrelated write cannot revert a rename it never saw.
   */
  slug?: string | null;
  publishableKey?: string | null;
  /** Omitted by unrelated writers (auth, integrations) so branding is preserved. */
  branding?: TenantBrandingConfig;
  /** Omitted by unrelated writers so the enabled-extension list is preserved. */
  extensions?: string[];
  /** Written only by the catalog build worker; explicit `null` clears it. */
};

/**
 * Tenant settings as returned by `get()`.
 *
 * `get()` does not create a row, so a tenant that has never stored settings has no `id` to report.
 * Returning defaults with a fabricated id (or writing a row just to have one) would both be worse:
 * the first invents identity, the second turns a read into a write. Callers that only read config
 * fields are unaffected; only code that treated a non-empty `id` as proof the row exists needs care.
 */

export type TenantSettingsView = Omit<TenantSettingsDTO, "id"> & { id: string | null };

export interface TenantSettingsService {
  get(orgId: string): Promise<TenantSettingsView>;
  /**
   * Read past the in-process cache.
   *
   * `get()` is deliberately cached for 30 s (the storefront hot path), which is right for a display
   * value and wrong for a value that decides a write: a rename's `previousSlug` must be the row's
   * current slug, not one a replica cached before an earlier change. Optional only so structural
   * fakes stay valid; the documents service always implements it, and a caller that needs freshness
   * should treat its absence as "this fake has no cache".
   */
  getFresh?(orgId: string): Promise<TenantSettingsView>;
  upsert(
    orgId: string,
    data: TenantSettingsUpsert,
    audit?: TenantSettingsAudit,
  ): Promise<TenantSettingsDTO>;
  resolveStoreSlug(slug: string): Promise<string | null>;
  findOrgIdByOAuthConnectionId(connectionId: string): Promise<string | null>;
}
