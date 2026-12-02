/**
 * Digest / batching (RFC-COMMS-003b).
 *
 * `notify({ digestKey, digestWindowMs })` appends an item instead of sending; a flush groups the
 * items whose window has closed and sends **one** message for them. The alternative — a count in
 * Redis — loses the items on restart and cannot answer "what is in this digest?".
 *
 * The grouping is done in SQL (`group by org, user, key`) so the flush is one query per tick, not
 * one per user.
 */
import { and, inArray, isNull, lte, sql } from "drizzle-orm";
import type { Database } from "../../drizzle";
import { StorageError } from "../../kernel/errors/domain-error";
import type { NotifyInput } from "./ports";
import { commsDigestBuffer } from "./schema";

/** What a buffered item needs to become a send. Scheduling fields are stripped. */
export type DigestItem = Omit<NotifyInput, "sendAt" | "delayMs" | "cancellationKey" | "digestKey">;

export async function appendDigestItem(
  db: Database,
  input: {
    orgId: string;
    userId: string;
    digestKey: string;
    windowMs: number;
    item: DigestItem;
  },
): Promise<{ id: string; dueAt: Date }> {
  const dueAt = new Date(Date.now() + Math.max(1_000, input.windowMs));
  const [row] = await db
    .insert(commsDigestBuffer)
    .values({
      orgId: input.orgId,
      userId: input.userId,
      digestKey: input.digestKey,
      dueAt,
      item: input.item as unknown as Record<string, unknown>,
    })
    .returning({ id: commsDigestBuffer.id, dueAt: commsDigestBuffer.dueAt });
  if (!row)
    throw new StorageError("could not buffer the digest item", { table: "comms_digest_items" });
  return { id: row.id, dueAt: row.dueAt };
}

export interface DueDigestGroup {
  orgId: string;
  userId: string;
  digestKey: string;
  itemIds: string[];
  items: DigestItem[];
}

/** One row per (org, user, key) whose window has closed; bounded per tick. */
export async function listDueDigestGroups(
  db: Database,
  now: Date = new Date(),
  limit = 50,
): Promise<DueDigestGroup[]> {
  const rows = await db
    .select({
      orgId: commsDigestBuffer.orgId,
      userId: commsDigestBuffer.userId,
      digestKey: commsDigestBuffer.digestKey,
      itemIds: sql<
        string[]
      >`array_agg(${commsDigestBuffer.id} order by ${commsDigestBuffer.createdAt})`,
      items: sql<
        Record<string, unknown>[]
      >`jsonb_agg(${commsDigestBuffer.item} order by ${commsDigestBuffer.createdAt})`,
    })
    .from(commsDigestBuffer)
    .where(and(isNull(commsDigestBuffer.flushedAt), lte(commsDigestBuffer.dueAt, now)))
    .groupBy(commsDigestBuffer.orgId, commsDigestBuffer.userId, commsDigestBuffer.digestKey)
    .limit(Math.min(Math.max(limit, 1), 500));

  return rows.map((row) => ({
    orgId: row.orgId,
    userId: row.userId,
    digestKey: row.digestKey,
    itemIds: row.itemIds,
    items: row.items as unknown as DigestItem[],
  }));
}

/** Marked after the digest send succeeded, so a crash re-sends rather than drops. */
export async function markDigestFlushed(db: Database, itemIds: string[]): Promise<void> {
  if (itemIds.length === 0) return;
  await db
    .update(commsDigestBuffer)
    .set({ flushedAt: new Date() })
    .where(inArray(commsDigestBuffer.id, itemIds));
}

/** What the template gets: a count and a newline-joined list, so no array support is needed. */
export function digestVariables(items: DigestItem[]): Record<string, string> {
  return {
    count: String(items.length),
    itemsText: items.map((item) => item.variables?.title ?? item.trigger).join("\n"),
  };
}
