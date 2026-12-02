import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * The transactional outbox (SRV-C-03): one row per event that must survive the process that produced it.
 *
 * `published_at` is the marker the relay works from: null means the event is still owed. The partial index keeps the relay's scan proportional to the backlog rather than
 * to the table, which is the same shape the comms delivery queue uses.
 */
export const outboxEvents = pgTable(
  "outbox_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").notNull(),
    topic: text("topic").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    attempts: text("attempts").notNull().default("0"),
  },
  (table) => [
    index("outbox_events_unpublished_idx")
      .on(table.createdAt)
      .where(sql`${table.publishedAt} is null`),
  ],
);
