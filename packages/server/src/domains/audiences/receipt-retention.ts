import { and, eq, lt, sql } from "drizzle-orm";
import type { Database } from "../../drizzle";
import { audienceActivityReceipts } from "./schema";

/** Days an activity receipt is kept. Env-overridable because the decision makes retention — not clearing — the control (SRV-CX-09). */
export const DEFAULT_RECEIPT_RETENTION_DAYS = 90;

export function receiptRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number(env.AUDIENCE_RECEIPT_RETENTION_DAYS ?? DEFAULT_RECEIPT_RETENTION_DAYS);
  // A non-numeric or non-positive value falls back to the default: a typo must not become "delete everything" or "never delete".
  return Number.isFinite(parsed) && parsed > 0
    ? Math.floor(parsed)
    : DEFAULT_RECEIPT_RETENTION_DAYS;
}

/**
 * Deletes receipts older than the window, bounded per call.
 *
 * Bounded for the same reason every other sweep here is: a table that grew for a month cannot be emptied in one statement without a long lock, and a backlog should
 * drain across ticks rather than stall one. Only `processed` receipts are eligible — a pending one is work in flight, and deleting it would lose the attempt.
 */
export async function sweepAudienceReceipts(
  db: Database,
  options: { now?: Date; limit?: number; days?: number } = {},
): Promise<{ deleted: number; cutoff: Date }> {
  const days = options.days ?? receiptRetentionDays();
  const limit = options.limit ?? 500;
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

  const rows = await db
    .delete(audienceActivityReceipts)
    .where(
      and(
        eq(audienceActivityReceipts.status, "processed"),
        lt(audienceActivityReceipts.createdAt, cutoff),
        sql`${audienceActivityReceipts.id} in (select id from ${audienceActivityReceipts} where status = 'processed' and created_at < ${cutoff.toISOString()} limit ${limit})`,
      ),
    )
    .returning({ id: audienceActivityReceipts.id });

  return { deleted: rows.length, cutoff };
}
