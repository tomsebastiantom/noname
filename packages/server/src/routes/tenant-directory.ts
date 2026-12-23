import { listTenantSettingsSlugs } from "../domains/documents/adapters/content-scope";
import type { EvidenceService } from "../domains/evidence/ports";
import { createTenantDirectoryDomain } from "../domains/tenant-registry";
import { createTenantDirectoryPostgresStore } from "../domains/tenant-registry/adapters/postgres";
import type { TenantDirectoryStore } from "../domains/tenant-registry/ports";
import type { Database } from "../drizzle";
import { ConflictError, NotFoundError } from "../kernel/errors/domain-error";
import { readPurgeState } from "./tenant-purge-state";

type DirectoryDeps = Parameters<typeof createTenantDirectoryDomain>[0];

/**
 * Composes the tenant directory: offboarding, soft delete, purge, purge status and release history.
 *
 * The store is built here and used directly by the closures that need to read or write the directory row — `TenantDirectoryService extends TenantDirectoryStore`,
 * so reading through the store is the same read, and it removes the circular reference the block had while it lived in composition.
 */
export function createTenantDirectory(options: {
  db: Database;
  /**
   * The directory store may be built by the composition root instead: the site-domain service needs the
   * same instance as its projection, and the two are constructed in opposite order otherwise.
   */
  store?: TenantDirectoryStore;
  evidence: EvidenceService;
  verdict: NonNullable<DirectoryDeps["verdict"]>;
  acknowledge: NonNullable<DirectoryDeps["acknowledge"]>;
  rollback: NonNullable<DirectoryDeps["rollback"]>;
  /** The site identity service, so the platform operator's domain override shares the tenant route's logic. */
  domain?: DirectoryDeps["domain"];
  /** The locale settings service, so the platform operator's locale override shares the tenant logic. */
  locales?: DirectoryDeps["locales"];
  purge: (input: {
    orgId: string;
    actorId: string;
  }) => Promise<{ purged: boolean; state: unknown }>;
}): { directory: ReturnType<typeof createTenantDirectoryDomain>; store: TenantDirectoryStore } {
  const store =
    options.store ??
    createTenantDirectoryPostgresStore(options.db, {
      listTenantSlugs: () => listTenantSettingsSlugs(options.db),
    });

  const directory = createTenantDirectoryDomain({
    store,
    domain: options.domain,
    locales: options.locales,
    verdict: (input) => options.verdict(input),
    acknowledge: (input) => options.acknowledge(input),
    rollback: (input) => options.rollback(input),
    softDelete: async ({ orgId }) => {
      const entry = await store.get(orgId);
      if (!entry) throw new NotFoundError("Tenant directory", orgId);
      // Offboarding revokes, delete hides. Requiring the earlier step keeps the two from being confused.
      if (entry.status !== "offboarding") {
        throw new ConflictError(
          `Tenant ${orgId} must be offboarding before it can be deleted (is ${entry.status})`,
          { orgId },
        );
      }
      await store.upsert({ orgId, slug: entry.slug, status: "deleted" });
      return { status: "deleted" };
    },
    purge: async ({ orgId, actorId }) => options.purge({ orgId, actorId }) as never,
    purgeStatus: async ({ orgId }) => {
      const state = await readPurgeState(options.db, orgId);
      const entry = await store.get(orgId);
      if (entry) return { tenant: "present" as const, state };
      // The row is gone. A purge removes it, so "gone" and "purged" are the same fact — but only if the platform audit says so;
      // otherwise the org is simply unknown, and reporting it as purged would invent a history.
      const platformOrgId = process.env.PLATFORM_ORG_ID?.trim();
      if (!platformOrgId) return { tenant: "unknown" as const, state: null };
      const purged =
        (
          await options.evidence.listAuditAcross({
            orgId: platformOrgId,
            action: "platform.tenant.purged",
            // Filtered by the adapter: reading the newest N purges platform-wide would answer "unknown" for any tenant purged before them.
            subjectId: orgId,
            limit: 1,
          })
        ).length > 0;
      return purged
        ? { tenant: "purged" as const, state: null }
        : { tenant: "unknown" as const, state: null };
    },
    history: async (input) =>
      options.evidence.listAuditAcross({
        orgId: input.orgId,
        actionPrefix: "platform.release.",
        limit: input.limit ?? 50,
      }),
  });

  // The store travels with the domain: composition needs both, and one binding is one place to keep them consistent.
  return { directory, store };
}
