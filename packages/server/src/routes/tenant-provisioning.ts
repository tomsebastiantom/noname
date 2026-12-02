import type { createPlatformAccessDomain } from "../domains/auth/platform-access";
import { CREDENTIAL_ACTIONS } from "../domains/auth/platform-access/actions";
import type { EvidenceService } from "../domains/evidence/ports";
import type { TenantDirectoryStore } from "../domains/tenant-registry/ports";
import { createTenantProvisioningDomain } from "../domains/tenant-registry/provisioning";
import { createTenantProvisioningStore } from "../domains/tenant-registry/provisioning/adapters/postgres";
import { createZitadelProvisioner } from "../domains/tenant-registry/provisioning/adapters/zitadel";
import type { Database } from "../drizzle";
import { NotFoundError } from "../kernel/errors/domain-error";

type ProvisioningDeps = Parameters<typeof createTenantProvisioningDomain>[0];

/**
 * Composes the tenant provisioning domain: the queue owns the run, so a request only records intent and returns 202.
 *
 * The directory adapter reads the **shared** store rather than the domain's service — same methods, one adapter for the table. Credential recording goes through
 * the platform-access domain, which owns the credential rows. Extracted from `bootstrap.ts` (SRV-C-01).
 */
export function createTenantProvisioning(options: {
  db: Database;
  enqueue: ProvisioningDeps["enqueue"];
  evidence: EvidenceService;
  platformCredentials: ReturnType<typeof createPlatformAccessDomain>;
  /** Ensures a new org receives the tenant-owned catalogue keys (`home`) so it can render a page. */
  ensureLayouts: NonNullable<ProvisioningDeps["ensureLayouts"]>;
  directoryStore: TenantDirectoryStore;
}): ReturnType<typeof createTenantProvisioningDomain> {
  return createTenantProvisioningDomain({
    store: createTenantProvisioningStore(options.db),
    // The queue owns the run; the request only records intent and returns 202.
    enqueue: options.enqueue,
    provisioner: createZitadelProvisioner(),
    // A new org must receive the tenant-owned catalogue keys (`home`) to render a page. Product keys resolve from the shared core.
    ensureLayouts: (orgId) => options.ensureLayouts(orgId),
    audit: async (input) => {
      const platformOrgId = process.env.PLATFORM_ORG_ID?.trim();
      if (!platformOrgId) return;
      await options.evidence.audit({
        orgId: platformOrgId,
        action: input.action,
        actorType: "service",
        actorId: input.actorId,
        subjectType: "platform.tenant_directory",
        subjectId: "backfill",
        ...(input.metadata ? { metadata: input.metadata } : {}),
      });
    },
    recordCredential: async (input) => {
      // Offboarding records a revocation; everything else records the creation and the grant that follows it.
      const actions =
        input.action === "revoked"
          ? [CREDENTIAL_ACTIONS.REVOKED]
          : [CREDENTIAL_ACTIONS.CREATED, CREDENTIAL_ACTIONS.GRANTED];
      for (const action of actions) {
        await options.platformCredentials.record({
          action,
          orgId: input.orgId,
          accountId: input.accountId,
          accountName: input.accountName,
          role: input.roleKey,
          actorType: "service",
          actorId: input.accountId,
        });
      }
    },
    directory: {
      list: async () =>
        (await options.directoryStore.list({ excludePlatform: false })).map((entry) => ({
          orgId: entry.orgId,
          slug: entry.slug,
        })),
      setStatus: async (orgId, status) => {
        const entry = await options.directoryStore.get(orgId);
        if (!entry) throw new NotFoundError("Tenant directory", orgId);
        await options.directoryStore.upsert({ orgId, slug: entry.slug, status });
      },
      upsert: async (input) => {
        await options.directoryStore.upsert({
          orgId: input.orgId,
          slug: input.slug,
          provisioningState: input.provisioningState,
        });
      },
    },
  });
}
