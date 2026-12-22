/**
 * A send that happens later (RFC-COMMS-003 §4).
 *
 * A row, not a delayed BullMQ job: the row is queryable ("what is queued for this tenant?"),
 * cancellable by key, and survives a Redis flush. The scanner is a platform schedule that ticks
 * once a minute, so the granularity of "send at" is a minute — acceptable for reminders, and the
 * reason this is not built on `setTimeout`.
 */
import { and, asc, eq, isNull, lte, sql } from "drizzle-orm";
import type { Database } from "../../drizzle";
import { StorageError } from "../../kernel/errors/domain-error";
import type { NotificationListPageQuery } from "./pagination";
import type { NotifyInput } from "./ports";
import { commsScheduled } from "./schema";

/** The fields a scheduled send replays; scheduling fields are stripped so a replay cannot recurse. */
export type ScheduledSendInput = Omit<NotifyInput, "sendAt" | "delayMs" | "cancellationKey">;

export interface ScheduleInput {
  orgId: string;
  deliverAt: Date;
  payload: ScheduledSendInput;
  /** Cancelling is by key, not by row id: the caller usually has a business key, not our uuid. */
  cancellationKey?: string;
}

export async function scheduleSend(
  db: Database,
  input: ScheduleInput,
): Promise<{ id: string; deliverAt: Date }> {
  const [row] = await db
    .insert(commsScheduled)
    .values({
      orgId: input.orgId,
      deliverAt: input.deliverAt,
      cancellationKey: input.cancellationKey ?? null,
      payload: input.payload as unknown as Record<string, unknown>,
    })
    .returning({ id: commsScheduled.id, deliverAt: commsScheduled.deliverAt });
  if (!row) throw new StorageError("could not schedule the send", { table: "comms_scheduled" });
  return { id: row.id, deliverAt: row.deliverAt };
}

/** Returns how many rows were cancelled — zero is a normal answer (already sent, or wrong key). */
export async function cancelScheduled(
  db: Database,
  orgId: string,
  cancellationKey: string,
): Promise<number> {
  const rows = await db
    .update(commsScheduled)
    .set({ cancelledAt: new Date() })
    .where(
      and(
        eq(commsScheduled.orgId, orgId),
        eq(commsScheduled.cancellationKey, cancellationKey),
        isNull(commsScheduled.cancelledAt),
        isNull(commsScheduled.processedAt),
      ),
    )
    .returning({ id: commsScheduled.id });
  return rows.length;
}

export interface DueScheduled {
  id: string;
  orgId: string;
  payload: ScheduledSendInput;
}

/**
 * Rows that are due and still owed. The scanner processes at most `limit` per tick so a backlog is
 * drained across ticks rather than in one long transaction.
 */
export async function listDueScheduled(
  db: Database,
  now: Date = new Date(),
  limit = 50,
): Promise<DueScheduled[]> {
  const rows = await db
    .select({
      id: commsScheduled.id,
      orgId: commsScheduled.orgId,
      payload: commsScheduled.payload,
    })
    .from(commsScheduled)
    .where(
      and(
        lte(commsScheduled.deliverAt, now),
        isNull(commsScheduled.cancelledAt),
        isNull(commsScheduled.processedAt),
      ),
    )
    .orderBy(asc(commsScheduled.deliverAt))
    .limit(Math.min(Math.max(limit, 1), 500));

  return rows.map((row) => ({
    id: row.id,
    orgId: row.orgId,
    payload: row.payload as unknown as ScheduledSendInput,
  }));
}

/** At-least-once: marked after the notify call succeeded, so a crash re-sends rather than drops. */
export async function markScheduledProcessed(db: Database, id: string): Promise<void> {
  await db.update(commsScheduled).set({ processedAt: new Date() }).where(eq(commsScheduled.id, id));
}

/** A queued-send row plus the exact microsecond `deliverAt` literal used as the cursor key. */
export interface ScheduledListRow {
  id: string;
  deliverAt: Date;
  payload: Record<string, unknown>;
  cursorDeliverAt: string;
}

/**
 * Rows still queued for a tenant — the operator answer to "what is scheduled?".
 *
 * Ordered `deliverAt ASC, id ASC` with a composite keyset (`deliverAt`, id); returns at most `limit + 1`
 * rows so the service can build a factual `nextCursor`.
 */
export async function listScheduled(
  db: Database,
  orgId: string,
  page: NotificationListPageQuery,
): Promise<ScheduledListRow[]> {
  if (!page) return [];
  const rows = await db
    .select({
      id: commsScheduled.id,
      deliverAt: commsScheduled.deliverAt,
      payload: commsScheduled.payload,
      cursorDeliverAt: sql<string>`to_char(${commsScheduled.deliverAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
    })
    .from(commsScheduled)
    .where(
      and(
        eq(commsScheduled.orgId, orgId),
        isNull(commsScheduled.cancelledAt),
        isNull(commsScheduled.processedAt),
        page.position
          ? sql`(${commsScheduled.deliverAt}, ${commsScheduled.id}) > (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`
          : undefined,
      ),
    )
    .orderBy(asc(commsScheduled.deliverAt), asc(commsScheduled.id))
    .limit(page.limit + 1);
  return rows;
}
