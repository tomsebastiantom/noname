import { and, eq, gt, inArray } from "drizzle-orm";
import { documents as documentsTable } from "../domains/documents/schema";
import type { EvidenceService } from "../domains/evidence/ports";
import { errorIssues as errorIssuesTable } from "../domains/observability/schema";
import { tenantProvisioning as tenantProvisioningTable } from "../domains/tenant-registry/provisioning/schema";
import {
  type PurgeState,
  purgeComplete,
  runPurgeSaga,
} from "../domains/tenant-registry/purge-saga";
import { tenantDirectory as tenantDirectoryTable } from "../domains/tenant-registry/schema";
import type { Database } from "../drizzle";
import { ConflictError } from "../kernel/errors/domain-error";
import { claimPurgeStep, readPurgeState, writePurgeState } from "./tenant-purge-state";

type DirectoryEntry = { orgId: string; status: string; slug: string };

/**
 * Builds the tenant purge: delete a deleted tenant's data in audited, resumable steps.
 *
 * `getEntry` is the only thing the saga needs from the directory domain, and taking it as a parameter is what keeps this module free of a circular reference —
 * the directory's own `purge` closure is built from this function.
 */
export function createTenantPurge(deps: {
  db: Database;
  getEntry: (orgId: string) => Promise<DirectoryEntry | null>;
  evidence: EvidenceService;
  /** Deletes the tenant's ZITADEL organisation; injected because it needs the management token rather than a value. */
  deleteIdpOrg: (orgId: string) => Promise<void>;
}): (orgId: string, actorId: string) => Promise<{ purged: boolean; state: PurgeState | null }> {
  return async function purgeTenant(
    orgId: string,
    actorId: string,
  ): Promise<{ purged: boolean; state: PurgeState | null }> {
    const { db } = deps;
    const entry = await deps.getEntry(orgId);
    if (!entry) return { purged: false, state: null };
    if (entry.status !== "deleted") {
      throw new ConflictError(
        `Tenant ${orgId} must be deleted before it can be purged (is ${entry.status})`,
        { orgId },
      );
    }

    const state = await runPurgeSaga(orgId, actorId, {
      now: () => new Date(),
      readState: (id) => readPurgeState(db, id),
      writeState: (id, next) => writePurgeState(db, id, next),
      claimStep: (id, step) => claimPurgeStep(db, id, step),
      deleteDocumentsBatch: async (tenantOrgId, afterId, limit) => {
        const rows = await db
          .select({ id: documentsTable.id })
          .from(documentsTable)
          .where(
            afterId === null
              ? eq(documentsTable.orgId, tenantOrgId)
              : and(eq(documentsTable.orgId, tenantOrgId), gt(documentsTable.id, afterId)),
          )
          .orderBy(documentsTable.id)
          .limit(limit);
        if (rows.length === 0) return { deleted: 0, lastId: afterId };
        const lastId = rows[rows.length - 1]?.id ?? afterId;
        await db.delete(documentsTable).where(
          inArray(
            documentsTable.id,
            rows.map((row) => row.id),
          ),
        );
        return { deleted: rows.length, lastId };
      },
      deleteIdpOrg: (tenantOrgId) => deps.deleteIdpOrg(tenantOrgId),
      isGone: (cause) =>
        /already gone|not found|\b(404|410)\b/i.test(
          cause instanceof Error ? cause.message : String(cause),
        ),
      // The control-plane steps delete and record `done` in one transaction, and the transaction lives here rather than being handed to the saga as a
      // callback: every other adapter in this repo owns its own.
      commitControlStep: async (tenantOrgId, step, next) =>
        db.transaction(async (tx) => {
          await tx
            .update(tenantDirectoryTable)
            .set({ purgeState: next as unknown as Record<string, unknown> })
            .where(eq(tenantDirectoryTable.orgId, tenantOrgId));
          if (step === "provisioning") {
            await tx
              .delete(tenantProvisioningTable)
              .where(eq(tenantProvisioningTable.orgId, tenantOrgId));
          } else {
            // The tenant's error issue catalog/state belongs to the tenant; remove it in the same
            // transaction that deletes the directory row, before control rows disappear.
            await tx.delete(errorIssuesTable).where(eq(errorIssuesTable.orgId, tenantOrgId));
            await tx
              .delete(tenantDirectoryTable)
              .where(eq(tenantDirectoryTable.orgId, tenantOrgId));
          }
        }),
      audit: async ({ orgId: tenantOrgId, actorId: purgeActor, slug }) => {
        // Platform stream: the tenant's own stream is what is being removed.
        const platformOrgId = process.env.PLATFORM_ORG_ID?.trim();
        if (!platformOrgId) return;
        await deps.evidence.audit({
          orgId: platformOrgId,
          action: "platform.tenant.purged",
          actorType: "service",
          actorId: purgeActor,
          subjectType: "platform.tenant",
          subjectId: tenantOrgId,
          metadata: { slug },
        });
      },
      // The tenant's current site slug (the directory row is a projection of it), used only to label
      // the platform audit entry. The IdP org is deleted by `orgId`, not by slug, so a rename does not
      // change which organisation is removed.
      slug: async () => entry.slug,
    });

    return { purged: purgeComplete(state), state };
  };
}
