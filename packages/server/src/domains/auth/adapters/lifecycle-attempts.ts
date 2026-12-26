import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, lt } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import type {
  BeginLifecycleAttemptInput,
  LifecycleAttempt,
  LifecycleAttemptStatus,
  LifecycleAttemptStore,
} from "../lifecycle-attempts";
import { authLifecycleAttempts } from "../schema";

type AttemptRow = typeof authLifecycleAttempts.$inferSelect;

const TERMINAL_STATUSES: readonly LifecycleAttemptStatus[] = ["finalized", "failed"];

async function terminalIdsBefore(db: Database, cutoff: Date, limit: number): Promise<string[]> {
  const rows = await db
    .select({ id: authLifecycleAttempts.id })
    .from(authLifecycleAttempts)
    .where(
      and(
        inArray(authLifecycleAttempts.status, TERMINAL_STATUSES),
        lt(authLifecycleAttempts.updatedAt, cutoff),
      ),
    )
    .orderBy(asc(authLifecycleAttempts.updatedAt), asc(authLifecycleAttempts.id))
    .limit(limit);
  return rows.map((row) => row.id);
}

function mapAttempt(row: AttemptRow): LifecycleAttempt {
  return {
    id: row.id,
    orgId: row.orgId,
    action: row.action,
    targetUserId: row.targetUserId,
    targetRole: row.targetRole,
    actorId: row.actorId,
    idempotencyKey: row.idempotencyKey,
    status: row.status as LifecycleAttemptStatus,
    occurredAt: row.occurredAt,
    metadata: row.metadata ?? null,
    failureReason: row.failureReason,
    providerAppliedAt: row.providerAppliedAt,
    finalizedAt: row.finalizedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function createPostgresLifecycleAttemptStore(db: Database): LifecycleAttemptStore {
  return {
    async findOpenForTarget(orgId, targetUserId) {
      const rows = await db
        .select()
        .from(authLifecycleAttempts)
        .where(
          and(
            eq(authLifecycleAttempts.orgId, orgId),
            eq(authLifecycleAttempts.targetUserId, targetUserId),
            inArray(authLifecycleAttempts.status, ["pending", "provider_applied"]),
          ),
        )
        .orderBy(asc(authLifecycleAttempts.createdAt), asc(authLifecycleAttempts.id));
      return rows.map(mapAttempt);
    },

    async begin(input: BeginLifecycleAttemptInput) {
      const id = randomUUID();
      const [row] = await db
        .insert(authLifecycleAttempts)
        .values({
          id,
          orgId: input.orgId,
          action: input.action,
          targetUserId: input.targetUserId,
          targetRole: input.targetRole ?? null,
          actorId: input.actorId,
          idempotencyKey: `auth.lifecycle:${id}`,
          status: "pending",
          occurredAt: input.occurredAt,
          metadata: input.metadata,
        })
        .returning();
      if (!row) {
        throw new StorageError("The lifecycle attempt could not be recorded before the IdP write");
      }
      return mapAttempt(row);
    },

    async markProviderApplied(id, metadata) {
      const now = new Date();
      const [row] = await db
        .update(authLifecycleAttempts)
        .set({
          status: "provider_applied",
          metadata,
          providerAppliedAt: now,
          updatedAt: now,
        })
        .where(eq(authLifecycleAttempts.id, id))
        .returning();
      if (!row)
        throw new StorageError(
          "Lifecycle attempt disappeared before its provider result was recorded",
        );
      return mapAttempt(row);
    },

    async markProviderFailed(id, reason) {
      const [row] = await db
        .update(authLifecycleAttempts)
        .set({
          status: "failed",
          failureReason: reason,
          metadata: null,
          updatedAt: new Date(),
        })
        .where(eq(authLifecycleAttempts.id, id))
        .returning({ id: authLifecycleAttempts.id });
      if (!row)
        throw new StorageError(
          "Lifecycle attempt disappeared before its provider failure was recorded",
        );
    },

    async markFinalized(id) {
      const [row] = await db
        .update(authLifecycleAttempts)
        .set({
          status: "finalized",
          metadata: null,
          finalizedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(authLifecycleAttempts.id, id))
        .returning({ id: authLifecycleAttempts.id });
      if (!row)
        throw new StorageError("Lifecycle attempt disappeared before finalization was recorded");
    },

    async countTerminalBefore(cutoff, limit) {
      return (await terminalIdsBefore(db, cutoff, limit)).length;
    },

    async deleteTerminalBefore(cutoff, limit) {
      const ids = await terminalIdsBefore(db, cutoff, limit);
      if (ids.length === 0) return 0;
      // Delete exactly the selected ids, never re-evaluating the predicate: a row that became terminal after the
      // selection is not eligible in this pass and waits for the next tick.
      const rows = await db
        .delete(authLifecycleAttempts)
        .where(inArray(authLifecycleAttempts.id, ids))
        .returning({ id: authLifecycleAttempts.id });
      return rows.length;
    },
  };
}
