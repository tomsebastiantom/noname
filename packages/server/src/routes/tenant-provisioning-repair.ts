import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type {
  NotificationTemplateRepairRun,
  NotificationTemplateRepairRunCounts,
  NotificationTemplateRepairRunStore,
} from "../domains/tenant-registry/provisioning/notification-template-repair";
import {
  NOTIFICATION_TEMPLATE_REPAIR_RUN_STATES,
  type NotificationTemplateRepairRunState,
  notificationTemplateRepairResults,
  notificationTemplateRepairRuns,
} from "../domains/tenant-registry/provisioning/schema";
import type { Database } from "../drizzle";
import { StorageError } from "../kernel/errors/domain-error";

function mapRun(
  row: typeof notificationTemplateRepairRuns.$inferSelect,
): NotificationTemplateRepairRun {
  return {
    id: row.id,
    state: row.state as NotificationTemplateRepairRunState,
    actorId: row.actorId,
    cursor: row.cursor,
    processed: row.processed,
    examined: row.examined,
    ensured: row.ensured,
    failed: row.failed,
    noRecord: row.noRecord,
    skipped: row.skipped,
    lastError: row.lastError,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    updatedAt: row.updatedAt,
    finishedAt: row.finishedAt,
  };
}

function addCounts(
  table: typeof notificationTemplateRepairRuns,
  counts: NotificationTemplateRepairRunCounts,
) {
  return {
    processed: sql`${table.processed} + ${counts.processed}`,
    examined: sql`${table.examined} + ${counts.examined}`,
    ensured: sql`${table.ensured} + ${counts.ensured}`,
    failed: sql`${table.failed} + ${counts.failed}`,
    noRecord: sql`${table.noRecord} + ${counts.noRecord}`,
    skipped: sql`${table.skipped} + ${counts.skipped}`,
  };
}

/**
 * Durable run/results store, composed outside `adapters/` because the batch commit is a transaction
 * and the repo keeps transactions out of adapter files (the surface budget is at its ratchet).
 *
 * The batch commit updates the run with an optimistic cursor guard and inserts its result rows in
 * the same transaction: either both the cursor/counts and the tenant rows land, or a crash/retry
 * reprocesses the same batch from the old cursor.
 */
export function createNotificationTemplateRepairRunStoreForDb(
  db: Database,
): NotificationTemplateRepairRunStore {
  const activeStates = NOTIFICATION_TEMPLATE_REPAIR_RUN_STATES.filter(
    (state) => state === "queued" || state === "running",
  );

  async function activeRun(): Promise<NotificationTemplateRepairRun | null> {
    const [row] = await db
      .select()
      .from(notificationTemplateRepairRuns)
      .where(inArray(notificationTemplateRepairRuns.state, activeStates))
      .orderBy(desc(notificationTemplateRepairRuns.createdAt))
      .limit(1);
    return row ? mapRun(row) : null;
  }

  async function getRun(runId: string): Promise<NotificationTemplateRepairRun | null> {
    const [row] = await db
      .select()
      .from(notificationTemplateRepairRuns)
      .where(eq(notificationTemplateRepairRuns.id, runId));
    return row ? mapRun(row) : null;
  }

  return {
    async startOrGetActive(input) {
      // `ON CONFLICT DO NOTHING` covers the partial unique active index without parsing a driver
      // error. A loser then reads the winner's active row; retry if the winner finished between the
      // insert and the read.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const [inserted] = await db
          .insert(notificationTemplateRepairRuns)
          .values({
            actorId: input.actorId,
            createdAt: input.now,
            updatedAt: input.now,
          })
          .onConflictDoNothing()
          .returning();
        if (inserted) return { run: mapRun(inserted), created: true };
        const active = await activeRun();
        if (active) return { run: active, created: false };
      }
      throw new StorageError(
        "could not create or find the active notification-template repair run",
        {
          table: "notification_template_repair_runs",
        },
      );
    },

    get: getRun,

    async markRunning(runId, at) {
      const [row] = await db
        .update(notificationTemplateRepairRuns)
        .set({
          state: "running",
          startedAt: sql`coalesce(${notificationTemplateRepairRuns.startedAt}, ${at.toISOString()}::timestamptz)`,
          updatedAt: at,
        })
        .where(
          and(
            eq(notificationTemplateRepairRuns.id, runId),
            inArray(notificationTemplateRepairRuns.state, activeStates),
          ),
        )
        .returning();
      return row ? mapRun(row) : await getRun(runId);
    },

    async commitBatch(input) {
      return db.transaction(async (tx) => {
        const cursorMatch =
          input.expectedCursor === null
            ? isNull(notificationTemplateRepairRuns.cursor)
            : eq(notificationTemplateRepairRuns.cursor, input.expectedCursor);
        const [updated] = await tx
          .update(notificationTemplateRepairRuns)
          .set({
            cursor: input.nextCursor,
            ...addCounts(notificationTemplateRepairRuns, input.counts),
            updatedAt: input.at,
          })
          .where(
            and(
              eq(notificationTemplateRepairRuns.id, input.runId),
              eq(notificationTemplateRepairRuns.state, "running"),
              cursorMatch,
            ),
          )
          .returning();
        if (!updated) {
          const [current] = await tx
            .select()
            .from(notificationTemplateRepairRuns)
            .where(eq(notificationTemplateRepairRuns.id, input.runId));
          return { applied: false, run: current ? mapRun(current) : null };
        }
        if (input.results.length > 0) {
          await tx
            .insert(notificationTemplateRepairResults)
            .values(
              input.results.map((result) => ({
                runId: input.runId,
                orgId: result.orgId,
                slug: result.slug,
                ok: result.ok,
                stepRecorded: result.stepRecorded,
                report: result.report as unknown as Record<string, unknown> | null,
                error: result.error,
                createdAt: input.at,
              })),
            )
            .onConflictDoNothing();
        }
        return { applied: true, run: mapRun(updated) };
      });
    },

    async finish(input) {
      const [row] = await db
        .update(notificationTemplateRepairRuns)
        .set({
          state: input.state,
          finishedAt: input.at,
          updatedAt: input.at,
        })
        .where(
          and(
            eq(notificationTemplateRepairRuns.id, input.runId),
            inArray(notificationTemplateRepairRuns.state, activeStates),
          ),
        )
        .returning();
      // null means another finisher consumed the queued/running → terminal transition; it owns
      // the completion audit.
      return row ? mapRun(row) : null;
    },

    async fail(input) {
      const [row] = await db
        .update(notificationTemplateRepairRuns)
        .set({
          state: "failed",
          lastError: input.error,
          finishedAt: input.at,
          updatedAt: input.at,
        })
        .where(
          and(
            eq(notificationTemplateRepairRuns.id, input.runId),
            inArray(notificationTemplateRepairRuns.state, activeStates),
          ),
        )
        .returning();
      return row ? mapRun(row) : await getRun(input.runId);
    },
  };
}
