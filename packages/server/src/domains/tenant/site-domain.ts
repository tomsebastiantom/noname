import { assertValidStoreSlug, normalizeStoreSlug } from "@noname/shared";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import {
  ConflictError,
  DomainError,
  ServiceUnavailableError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { PLATFORM_HOST_SLUG } from "../../platform/site-id";
import type { EdgeSlugCache } from "../edge/slug-cache";
import type { EvidenceAuditInput } from "../evidence/ports";

/**
 * The tenant's public identity: `tenant_settings.slug`, the label that becomes the storefront host
 * and that the edge resolves to an org through KV.
 *
 * **One writer.** The slug has always been a field on the settings document, but a slug change is not
 * an ordinary settings edit: it frees a hostname and claims another, so it must be validated against
 * the reserved vocabulary, checked for a competing claim, recorded, and reflected at the edge. Before
 * this service, `PUT /tenant_settings/default` wrote it inline — a second path that could rename a
 * site with no audit row and no cache invalidation. Both routes now call this service; the settings
 * document is the only *store*, and this is the only *writer*.
 *
 * The directory row's `slug` is the tenant's **current** public slug, not a historical one: it is
 * kept in step here (a projection, never a second source) because the directory's unique index is
 * what frees the old slug for a future tenant — leaving the stale value would let a rename burn a
 * hostname forever. The purge saga only labels its audit with this value; it deletes the IdP org by
 * `orgId`, so nothing depends on the historical slug being retained.
 */
export type SiteDomain = { orgId: string; slug: string | null };

export type SiteDomainChangeInput = {
  /** The org being renamed. The tenant route derives it from the authenticated request. */
  orgId: string;
  /** The caller's own org. Checked against `orgId` unless the call is the platform override. */
  actorOrgId: string;
  slug: string;
  actorId: string;
  actorType: "user" | "service";
  /** `tenant` may only rename its own org; `platform` is the operator override (already authorized). */
  via: "tenant" | "platform";
};

export interface SiteDomainService {
  read(orgId: string): Promise<SiteDomain>;
  change(input: SiteDomainChangeInput): Promise<SiteDomain>;
}

/** The audit action a slug change writes to the tenant's own stream. */
export const SITE_DOMAIN_CHANGED_ACTION = "tenant.slug.changed";

/** The two methods this service needs from the tenant directory; the store satisfies it structurally. */
export interface SiteDirectoryProjection {
  get(orgId: string): Promise<{ orgId: string; slug: string } | null>;
  upsert(input: { orgId: string; slug: string }): Promise<unknown>;
}

export interface SiteDomainDeps {
  settings: Pick<TenantSettingsService, "get" | "upsert" | "resolveStoreSlug">;
  audit: { audit(input: EvidenceAuditInput): Promise<unknown> };
  cache: EdgeSlugCache;
  /** Optional: an org may have no directory row (pre-directory orgs, tests). */
  directory?: SiteDirectoryProjection;
}

export function createSiteDomainService(deps: SiteDomainDeps): SiteDomainService {
  async function read(orgId: string): Promise<SiteDomain> {
    const settings = await deps.settings.get(orgId);
    return { orgId, slug: settings.slug };
  }

  /**
   * Keep the inventory's copy of the public slug current. It is a projection, not a second source:
   * a failure here fails the change, because the directory is what the platform console lists.
   */
  async function syncDirectory(orgId: string, slug: string): Promise<void> {
    if (!deps.directory) return;
    const entry = await deps.directory.get(orgId);
    if (!entry || entry.slug === slug) return;
    await deps.directory.upsert({ orgId, slug });
  }

  return {
    read,

    async change(input) {
      // The tenant route derives the org from the edge-signed request; `via: "tenant"` therefore cannot
      // name another tenant. This is the domain-level half of that guard, so a future caller cannot
      // bypass it by not going through the HTTP route.
      if (input.via !== "platform" && input.actorOrgId !== input.orgId) {
        throw new DomainError("Cross-tenant site domain change refused", "FORBIDDEN", 403, {
          actorOrgId: input.actorOrgId,
          targetOrgId: input.orgId,
        });
      }

      const next = normalizeStoreSlug(input.slug);
      try {
        assertValidStoreSlug(next);
      } catch (cause) {
        // `assertValidStoreSlug` throws a plain Error; a validation failure is the caller's mistake and
        // must be a 400, not the 500 the raw error became on the settings route.
        throw new ValidationError("slug", cause instanceof Error ? cause.message : String(cause));
      }
      // `platform` is the operator console's host, not a tenant. The shared reserved set cannot carry
      // it (the edge's `storeSlugFromHost` uses the same set and must keep resolving `platform` to the
      // platform org), so the creation-side check lives here.
      if (next === PLATFORM_HOST_SLUG) {
        throw new ValidationError(
          "slug",
          `Store slug "${next}" is reserved for the operator console`,
        );
      }

      const owner = await deps.settings.resolveStoreSlug(next);
      if (owner && owner !== input.orgId) {
        throw new ConflictError(`Store slug "${next}" is already in use`, { slug: next });
      }

      const current = await deps.settings.get(input.orgId);
      const previousSlug = current.slug;

      if (previousSlug === next) {
        // Not a change. Still repair the directory projection: the rename may have committed on a
        // previous attempt whose directory write failed, and a retry must converge rather than no-op.
        await syncDirectory(input.orgId, next);
        return { orgId: input.orgId, slug: next };
      }

      // Authoritative write first. Everything after it can be retried; the reverse order (purge, then
      // write) would leave a window in which a request re-caches the old mapping *after* the rename.
      const saved = await deps.settings.upsert(input.orgId, { ...current, slug: next });
      await syncDirectory(input.orgId, next);

      const slugs = [previousSlug, next].filter(
        (slug): slug is string => typeof slug === "string" && slug.length > 0,
      );
      let purged: string[] = [];
      let purgeFailure: string | null = null;
      try {
        purged = await deps.cache.purge(slugs);
      } catch (cause) {
        purgeFailure = cause instanceof Error ? cause.message : String(cause);
      }

      // The audit is written even when the purge failed: the rename *did* happen, and an audit stream
      // that omits it because a cache call failed would be a worse lie than the failed call itself.
      await deps.audit.audit({
        orgId: input.orgId,
        action: SITE_DOMAIN_CHANGED_ACTION,
        actorType: input.actorType,
        actorId: input.actorId,
        subjectType: "tenant.site",
        subjectId: input.orgId,
        metadata: {
          previousSlug,
          slug: next,
          via: input.via,
          edgeInvalidation: purgeFailure ? "failed" : "purged",
          purged,
        },
      });

      if (purgeFailure) {
        // Loud, not silent: the settings row says `next`, the edge may still answer `old`. The operator
        // has to know, because the fix is a re-purge, not a second rename.
        throw new ServiceUnavailableError(
          "Site slug changed, but the edge slug cache could not be invalidated",
          {
            orgId: input.orgId,
            previousSlug,
            slug: next,
            keys: slugs.map((slug) => `slug:${slug}`),
            reason: purgeFailure,
          },
        );
      }

      return { orgId: input.orgId, slug: saved.slug ?? next };
    },
  };
}
