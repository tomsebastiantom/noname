import { eq, sql } from "drizzle-orm";
import type { Database } from "../../../../drizzle";
import {
  NotFoundError,
  StorageError,
  ValidationError,
} from "../../../../kernel/errors/domain-error";
import type { CreateProvisioningInput, ProvisioningRecord, ProvisioningStore } from "../ports";
import { type ProvisioningState, tenantProvisioning } from "../schema";

function mapRow(row: typeof tenantProvisioning.$inferSelect): ProvisioningRecord {
  return {
    orgId: row.orgId,
    slug: row.slug,
    defaultLocale: row.defaultLocale,
    idempotencyKey: row.idempotencyKey,
    state: row.state as ProvisioningState,
    steps: row.steps ?? {},
    requestedBy: row.requestedBy,
    attempts: row.attempts,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    finishedAt: row.finishedAt,
  };
}

export function createTenantProvisioningStore(db: Database): ProvisioningStore {
  return {
    async create(input: CreateProvisioningInput) {
      const orgId = input.orgId?.trim();
      if (!orgId) throw new ValidationError("orgId", "provisioning row requires a resolved org id");
      const [row] = await db
        .insert(tenantProvisioning)
        .values({
          orgId,
          slug: input.slug,
          defaultLocale: input.defaultLocale ?? null,
          idempotencyKey: input.idempotencyKey,
          requestedBy: input.requestedBy,
          steps: { directory: { status: "pending" } },
        })
        .onConflictDoNothing()
        .returning();
      if (row) return mapRow(row);

      // Conflict on either the org id or the idempotency key: return what exists instead of failing.
      const existing =
        (await this.get(orgId)) ?? (await this.findByIdempotencyKey(input.idempotencyKey));
      if (!existing)
        throw new StorageError(`provisioning row for ${orgId} vanished during insert`, {
          table: "tenant_provisioning",
        });
      return existing;
    },

    async get(orgId) {
      const [row] = await db
        .select()
        .from(tenantProvisioning)
        .where(eq(tenantProvisioning.orgId, orgId));
      return row ? mapRow(row) : null;
    },

    async findByIdempotencyKey(key) {
      const [row] = await db
        .select()
        .from(tenantProvisioning)
        .where(eq(tenantProvisioning.idempotencyKey, key));
      return row ? mapRow(row) : null;
    },

    async update(orgId, patch) {
      const [row] = await db
        .update(tenantProvisioning)
        .set({
          ...(patch.state ? { state: patch.state } : {}),
          ...(patch.steps ? { steps: patch.steps } : {}),
          ...(patch.attempts !== undefined ? { attempts: patch.attempts } : {}),
          ...(patch.lastError !== undefined ? { lastError: patch.lastError } : {}),
          ...(patch.finishedAt !== undefined ? { finishedAt: patch.finishedAt } : {}),
          updatedAt: new Date(),
        })
        .where(eq(tenantProvisioning.orgId, orgId))
        .returning();
      if (!row) throw new NotFoundError("Tenant provisioning", orgId);
      return mapRow(row);
    },

    /**
     * Merge step keys into the map in the database, not in a caller's snapshot: `steps = steps || <patch>`.
     *
     * One statement, so two writers that were each holding an older copy (the queue's run and the owner invite) both
     * keep their key instead of the later write erasing the earlier one. Keys the patch does not name are untouched —
     * that is the whole point: a run that names `directory` must not remove `invite`.
     */
    async mergeSteps(orgId, steps) {
      // `undefined` is not JSON, and a key present-but-undefined must not become `null` where a step belongs: the
      // caller naming a key is the only thing that changes it.
      const patch = Object.fromEntries(
        Object.entries(steps).filter(([, step]) => step !== undefined),
      );
      const [row] = await db
        .update(tenantProvisioning)
        .set({
          steps: sql`${tenantProvisioning.steps} || ${JSON.stringify(patch)}::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(tenantProvisioning.orgId, orgId))
        .returning();
      if (!row) throw new NotFoundError("Tenant provisioning", orgId);
      return mapRow(row);
    },

    /** The one-key case of `mergeSteps`. */
    async mergeStep(orgId, key, step) {
      return this.mergeSteps(orgId, { [key]: step });
    },
  };
}
