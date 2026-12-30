import { index, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * The error issue catalog/state. ClickHouse owns the occurrence rows and therefore the counts;
 * Postgres owns the operator workflow (open/resolved/snoozed), the representative metadata and
 * the stable list keyset `last_seen DESC, issue_id ASC`.
 */
export const errorIssues = pgTable(
  "error_issues",
  {
    orgId: text("org_id").notNull(),
    issueId: text("issue_id").notNull(),
    /** open | resolved | snoozed. A snooze past snoozed_until reads as open. */
    status: text("status").notNull().default("open"),
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    firstSeen: timestamp("first_seen", { withTimezone: true }).notNull(),
    lastSeen: timestamp("last_seen", { withTimezone: true }).notNull(),
    firstRelease: text("first_release").notNull(),
    lastRelease: text("last_release").notNull(),
    title: text("title").notNull(),
    type: text("type").notNull(),
    route: text("route"),
    service: text("service").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.orgId, table.issueId] }),
    index("error_issues_org_last_seen_idx").on(table.orgId, table.lastSeen.desc(), table.issueId),
  ],
);
