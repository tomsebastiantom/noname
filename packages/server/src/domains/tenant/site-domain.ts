import { normalizeStoreSlug } from "@noname/shared";
import type {
  TenantSettingsService,
  TenantSettingsUpsert,
  TenantSettingsView,
} from "../../kernel/documents/ports";
import {
  DomainError,
  ServiceUnavailableError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { PLATFORM_HOST_SLUG } from "../../platform/site-id";
import type { EdgeSlugCache } from "../edge/slug-cache";
import type { EvidenceAuditEvent, EvidenceAuditInput } from "../evidence/ports";

/**
 * The tenant's public identity: `tenant_settings.slug`, the label that becomes the storefront host
 * and that the edge resolves to an org through KV.
 *
 * **One owner of renames.** The slug has always been a field on the settings document, but a slug
 * change is not an ordinary settings edit: it frees a hostname and claims another, so it must be
 * audited and reflected at the edge. Before this service, `PUT /tenant_settings/default` wrote it
 * inline — a second path that could rename a site with no audit row and no cache invalidation. The
 * settings routes call `change`; locale initialization/repair calls `claim`, which only fills an
 * **absent** settings slug with the value the tenant's directory row already holds. Both run the
 * same write → audit → purge → directory chain; the settings document is the only *store*, and a
 * rename (changing an existing slug) is owned here alone.
 *
 * Validation and the uniqueness claim are **not** repeated here: they live in
 * `TenantSettingsService.upsert`, which is the single write path for the document, so a change cannot
 * answer 400 for "reserved" here and 400-for-a-different-reason somewhere else. This service owns the
 * things that are not document invariants — the operator-console reservation and the post-write
 * chain.
 *
 * The post-write chain is deliberately ordered **write → audit → purge → directory**:
 * - the audit comes before the purge so a committed rename has a row even when the edge call fails,
 *   and a retry can recover `previousSlug` from it;
 * - the directory projection comes last so its failure cannot sit between the write and the purge;
 * - a failure in either later step is recorded in a second `change_incomplete` row and answered as a
 *   loud 503, never as a bare throw that leaves the rename half-applied and silent.
 *
 * The directory row's `slug` is the tenant's **current** public slug, from this rename onward: it is
 * kept in step here (a projection, never a second source) because the directory's unique index is
 * what frees the old slug for a future tenant — leaving the stale value would let a rename burn a
 * hostname forever. The purge saga only labels its audit with this value; it deletes the IdP org by
 * `orgId`, so nothing depends on the historical slug being retained.
 */
export type SiteDomain = { orgId: string; slug: string | null };

/** The rest of a settings write, when the settings route is the caller (one upsert, not two). */
export type SiteDomainSettingsPatch = Omit<TenantSettingsUpsert, "slug">;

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
  /** Other settings fields written in the same upsert (the settings route). */
  patch?: SiteDomainSettingsPatch;
};

/**
 * Claim the tenant's **absent** public slug (locale initial-set / missing-slug repair).
 *
 * Unlike `change`, a claim is never a rename: it only fills a settings document that has no slug,
 * and only with the slug the tenant's directory row already holds (the surviving projection of the
 * tenant's identity). A directory mismatch or absent directory row is refused — the operator must
 * use the site-domain endpoint to set/rename a host. `actorOrgId` is required on the tenant path and
 * ignored on the platform path (already authorized by the caller).
 */
export type SiteDomainClaimInput = {
  orgId: string;
  actorOrgId?: string;
  slug: string;
  actorId: string;
  actorType: "user" | "service";
  via: "tenant" | "platform";
  /** Other settings fields written in the same upsert (locale initial-set). */
  patch?: SiteDomainSettingsPatch;
};

export type SiteDomainChangeResult = { domain: SiteDomain; settings: TenantSettingsView };

export interface SiteDomainService {
  read(orgId: string): Promise<SiteDomain>;
  change(input: SiteDomainChangeInput): Promise<SiteDomainChangeResult>;
  claim(input: SiteDomainClaimInput): Promise<SiteDomainChangeResult>;
}

/** The audit action a slug change writes to the tenant's own stream, before the edge is touched. */
export const SITE_DOMAIN_CHANGED_ACTION = "tenant.slug.changed";
/** The follow-up row that records a purge or directory failure on an already-committed change. */
export const SITE_DOMAIN_INCOMPLETE_ACTION = "tenant.slug.change_incomplete";
export const SITE_DOMAIN_SUBJECT_TYPE = "tenant.site";

/** The two methods this service needs from the tenant directory; the store satisfies it structurally. */
export interface SiteDirectoryProjection {
  get(orgId: string): Promise<{ orgId: string; slug: string } | null>;
  upsert(input: { orgId: string; slug: string }): Promise<unknown>;
}

export interface SiteDomainDeps {
  settings: Pick<TenantSettingsService, "get" | "getFresh" | "upsert">;
  audit: {
    audit(input: EvidenceAuditInput): Promise<unknown>;
    /** Used to recover a failed attempt's `previousSlug` on retry; absent in minimal fakes. */
    listAudit?(
      orgId: string,
      subjectType?: string,
      subjectId?: string,
    ): Promise<EvidenceAuditEvent[]>;
  };
  cache: EdgeSlugCache;
  /**
   * The directory projection. **Required**, not optional: silently skipping it would leave the stale
   * slug in the directory's unique index, and the freed hostname could never be claimed again.
   */
  directory: SiteDirectoryProjection;
}

type LaterStep = {
  edgeInvalidation: "failed" | "purged";
  directorySync: "failed" | "pending";
};

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function createSiteDomainService(deps: SiteDomainDeps): SiteDomainService {
  async function readFresh(orgId: string): Promise<TenantSettingsView> {
    // A rename's `previousSlug` must be the row's current value, not one a replica cached 30 s ago.
    return deps.settings.getFresh ? deps.settings.getFresh(orgId) : deps.settings.get(orgId);
  }

  async function read(orgId: string): Promise<SiteDomain> {
    const settings = await deps.settings.get(orgId);
    return { orgId, slug: settings.slug };
  }

  /**
   * Keep the inventory's copy of the public slug current. It is a projection, not a second source:
   * a failure here fails the change (loudly), because the directory is what the platform console
   * lists and its unique index is what frees the old slug.
   */
  async function syncDirectory(orgId: string, slug: string): Promise<void> {
    // An org with no directory row (pre-directory orgs) has nothing to project; that is not a failure.
    const entry = await deps.directory.get(orgId);
    if (!entry || entry.slug === slug) return;
    await deps.directory.upsert({ orgId, slug });
  }

  async function auditChange(
    input: SiteDomainClaimInput,
    previousSlug: string | null,
    slug: string,
  ): Promise<void> {
    await deps.audit.audit({
      orgId: input.orgId,
      action: SITE_DOMAIN_CHANGED_ACTION,
      actorType: input.actorType,
      actorId: input.actorId,
      subjectType: SITE_DOMAIN_SUBJECT_TYPE,
      subjectId: input.orgId,
      metadata: {
        previousSlug,
        slug,
        via: input.via,
        edgeInvalidation: "requested",
        directorySync: "pending",
      },
    });
  }

  /**
   * Record a post-write failure on a rename that has already committed.
   *
   * One failure row, whatever the failing step, with the outcome of both later steps stated rather
   * than implied. `directorySync: "pending"` next to `edgeInvalidation: "failed"` means the purge
   * never completed, so the directory was deliberately not attempted.
   */
  async function auditIncomplete(
    input: SiteDomainClaimInput,
    previousSlug: string | null,
    slug: string,
    later: LaterStep,
    reason: string,
  ): Promise<void> {
    await deps.audit.audit({
      orgId: input.orgId,
      action: SITE_DOMAIN_INCOMPLETE_ACTION,
      actorType: input.actorType,
      actorId: input.actorId,
      subjectType: SITE_DOMAIN_SUBJECT_TYPE,
      subjectId: input.orgId,
      reason,
      metadata: { previousSlug, slug, via: input.via, ...later },
    });
  }

  /**
   * The old slug a failed purge still has to forget, recovered from the durable failure row.
   *
   * The settings row only knows the *new* slug after the write, so a retry cannot derive the old one
   * from state. The failure row can: it is exactly the record written for this slug's rename. Restricted
   * to `edgeInvalidation: "failed"` so an ordinary no-op save does not purge a previous owner's key.
   */
  async function pendingPreviousSlug(orgId: string, slug: string): Promise<string | null> {
    const listAudit = deps.audit.listAudit;
    if (!listAudit) return null;
    const rows = await listAudit(orgId, SITE_DOMAIN_SUBJECT_TYPE, orgId);
    for (const row of rows) {
      if (row.action !== SITE_DOMAIN_INCOMPLETE_ACTION) continue;
      const metadata = row.metadata as
        | { slug?: unknown; previousSlug?: unknown; edgeInvalidation?: unknown }
        | undefined;
      if (metadata?.slug !== slug) continue;
      if (metadata.edgeInvalidation !== "failed") return null;
      return typeof metadata.previousSlug === "string" && metadata.previousSlug.length > 0
        ? metadata.previousSlug
        : null;
    }
    return null;
  }

  /** The no-op/retry branch: nothing to write, but the previous attempt must be able to converge. */
  async function repair(
    input: SiteDomainClaimInput,
    current: TenantSettingsView,
    slug: string,
  ): Promise<SiteDomainChangeResult> {
    let saved = current;
    if (input.patch) {
      saved = await deps.settings.upsert(input.orgId, {
        ...input.patch,
        slug,
      });
    }
    const previous = await pendingPreviousSlug(input.orgId, slug);
    const slugs = previous && previous !== slug ? [previous, slug] : [slug];
    try {
      await deps.cache.purge(slugs);
    } catch (cause) {
      // The retry may already have written the patch above; a failed purge must not be a bare 503 that
      // leaves no record — record it exactly like the main path so the next retry still converges.
      const reason = messageOf(cause);
      await auditIncomplete(
        input,
        previous,
        slug,
        { edgeInvalidation: "failed", directorySync: "pending" },
        reason,
      );
      throw new ServiceUnavailableError(
        "Site domain is unchanged, but the edge slug cache could not be invalidated",
        {
          orgId: input.orgId,
          previousSlug: previous,
          slug,
          keys: slugs.map((key) => `slug:${key}`),
          reason,
        },
      );
    }
    try {
      await syncDirectory(input.orgId, slug);
    } catch (cause) {
      const reason = messageOf(cause);
      await auditIncomplete(
        input,
        previous,
        slug,
        { edgeInvalidation: "purged", directorySync: "failed" },
        reason,
      );
      throw new ServiceUnavailableError(
        "Site domain is unchanged, but the tenant directory projection could not be repaired",
        { orgId: input.orgId, slug, reason },
      );
    }
    return { domain: { orgId: input.orgId, slug }, settings: saved };
  }

  /** Authorization shared by rename and claim: a cross-tenant attempt is 403 regardless of configuration. */
  function authorize(input: { via: "tenant" | "platform"; actorOrgId?: string; orgId: string }) {
    if (input.via !== "platform" && input.actorOrgId !== input.orgId) {
      throw new DomainError("Cross-tenant site domain change refused", "FORBIDDEN", 403, {
        actorOrgId: input.actorOrgId,
        targetOrgId: input.orgId,
      });
    }
  }

  /** The commit point shared by rename and claim: write, audit, purge, directory sync. */
  async function commit(
    input: SiteDomainClaimInput,
    previousSlug: string | null,
    next: string,
  ): Promise<SiteDomainChangeResult> {
    // The write is the commit point, and it is also where reserved/duplicate slugs are refused.
    // Only the slug and the caller's patch are written: echoing the whole read document here spread
    // locale fields (`locales`/`defaultLocale`) back through an unrelated rename, letting a
    // synthesized/absent default materialize in storage.
    const saved = await deps.settings.upsert(input.orgId, {
      ...(input.patch ?? {}),
      slug: next,
    });

    await auditChange(input, previousSlug, next);

    const slugs = [previousSlug, next].filter(
      (slug): slug is string => typeof slug === "string" && slug.length > 0,
    );
    try {
      await deps.cache.purge(slugs);
    } catch (cause) {
      // The rename committed; the old host may still resolve. Record it and say so — the retry path
      // finds `previousSlug` in this row and purges both keys.
      const reason = messageOf(cause);
      await auditIncomplete(
        input,
        previousSlug,
        next,
        { edgeInvalidation: "failed", directorySync: "pending" },
        reason,
      );
      throw new ServiceUnavailableError(
        "Site slug changed, but the edge slug cache could not be invalidated",
        {
          orgId: input.orgId,
          previousSlug,
          slug: next,
          keys: slugs.map((key) => `slug:${key}`),
          reason,
        },
      );
    }

    try {
      await syncDirectory(input.orgId, next);
    } catch (cause) {
      const reason = messageOf(cause);
      await auditIncomplete(
        input,
        previousSlug,
        next,
        { edgeInvalidation: "purged", directorySync: "failed" },
        reason,
      );
      throw new ServiceUnavailableError(
        "Site slug changed, but the tenant directory projection could not be updated",
        { orgId: input.orgId, previousSlug, slug: next, reason },
      );
    }

    return { domain: { orgId: input.orgId, slug: saved.slug ?? next }, settings: saved };
  }

  /** Normalize and refuse the operator-console host; shared by rename and claim. */
  function validateNextSlug(raw: string): string {
    const next = normalizeStoreSlug(raw);
    // `platform` is the operator console's host, not a tenant. The shared reserved set cannot carry
    // it (the edge's `storeSlugFromHost` uses the same set and must keep resolving `platform` to
    // the platform org), so the creation-side check lives here. Validation of the rest — pattern,
    // length, other reserved names — is the settings service's, once.
    if (next === PLATFORM_HOST_SLUG) {
      throw new ValidationError(
        "slug",
        `Store slug "${next}" is reserved for the operator console`,
      );
    }
    return next;
  }

  return {
    read,

    async change(input) {
      authorize(input);

      // Fail closed before any state change. A deployment without the edge origin would otherwise
      // discover it after the write, when the only answer left is a stale host.
      deps.cache.assertReady();

      const next = validateNextSlug(input.slug);
      const current = await readFresh(input.orgId);
      const previousSlug = current.slug;

      if (previousSlug === next) return repair(input, current, next);

      return commit(input, previousSlug, next);
    },

    async claim(input) {
      authorize(input);

      // Same fail-closed/edge ordering as a rename: a claim is what makes the slug serve, so the
      // worker's negative `slug:<new>` cache must be purged before the tenant can become ready.
      deps.cache.assertReady();

      const next = validateNextSlug(input.slug);
      const current = await readFresh(input.orgId);
      const previousSlug = current.slug;
      // Tenant callers use their own endpoint; platform/provisioning callers get the operator override.
      const domainEndpoint =
        input.via === "tenant"
          ? "PUT /api/tenants/domain"
          : `PUT /api/platform/tenants/${input.orgId}/domain`;

      // A claim never changes an existing identity: the stored slug wins, and a different request is
      // an attempted rename that belongs to the site-domain endpoint.
      if (previousSlug && previousSlug !== next) {
        throw new ValidationError(
          "slug",
          `the site slug is already set; change it through ${domainEndpoint}`,
        );
      }

      // The directory row is the surviving projection of the tenant's identity. A claim must fill the
      // settings document with the value the directory already holds — never a second value — and a
      // tenant without a directory row has no identity to claim (use the domain endpoint).
      const entry = await deps.directory.get(input.orgId);
      if (!entry || entry?.slug !== next) {
        throw new ValidationError(
          "slug",
          entry
            ? `the tenant directory holds slug "${entry.slug}", not "${next}"; use ${domainEndpoint} to change the site slug`
            : `the tenant has no directory row to claim a slug from; use ${domainEndpoint} to set the site slug`,
        );
      }

      // Already claimed: converge (re-purge `slug:<next>`, sync the directory, write any locale patch)
      // through the no-op/retry branch. Missing: commit the claim (audit `previousSlug: null`).
      if (previousSlug === next) return repair(input, current, next);
      return commit(input, null, next);
    },
  };
}
