import { and, asc, eq, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import type { OutboxEventInput, OutboxExecutor, OutboxRow, OutboxStore } from "../ports";
import { outboxEvents } from "../schema";

export function createPostgresOutboxStore(db: Database): OutboxStore {
  return {
    async enqueue(executor: OutboxExecutor, event: OutboxEventInput): Promise<void> {
      await executor.insert(outboxEvents).values({
        orgId: event.orgId,
        topic: event.topic,
        payload: event.payload,
      });
    },

    async claimDue(olderThan: Date, limit: number): Promise<OutboxRow[]> {
      const rows = await db
        .select()
        .from(outboxEvents)
        .where(and(isNull(outboxEvents.publishedAt), lt(outboxEvents.createdAt, olderThan)))
        .orderBy(asc(outboxEvents.createdAt))
        .limit(limit);
      return rows.map((row) => ({
        id: row.id,
        orgId: row.orgId,
        topic: row.topic,
        payload: row.payload,
        createdAt: row.createdAt,
      }));
    },

    async markPublished(id: string): Promise<boolean> {
      // Set-once: the WHERE clause is what makes "did this call publish it?" answerable, so a duplicate relay cannot double-publish.
      const updated = await db
        .update(outboxEvents)
        .set({ publishedAt: sql`now()` })
        .where(and(eq(outboxEvents.id, id), isNull(outboxEvents.publishedAt)))
        .returning({ id: outboxEvents.id });
      return updated.length === 1;
    },
  };
}
