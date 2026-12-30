import { and, asc, desc, eq, gte, ilike, lte, or, sql, type SQL } from "drizzle-orm";
import type { ErrorIssueStatus } from "@noname/contracts";
import type { Database } from "../../../drizzle";
import { errorIssueTitle } from "../../../kernel/errors/error-identity";
import { errorIssues } from "../schema";
import type {
  ErrorIssueFilters,
  ErrorIssueRow,
  ErrorIssueStore,
  ErrorOccurrenceRecord,
} from "../ports";

function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

/**
 * Raw Drizzle `sql` fragments do not run JS values through a column encoder, so postgres.js
 * receives a Date object and fails. Bind timestamps as ISO text cast to timestamptz instead.
 */
function timestampText(date: Date): string {
  return date.toISOString();
}

function effectiveRow(row: typeof errorIssues.$inferSelect, now: Date): ErrorIssueRow {
  const rawStatus = row.status as ErrorIssueStatus;
  const liveSnooze =
    rawStatus === "snoozed" &&
    row.snoozedUntil !== null &&
    row.snoozedUntil.getTime() > now.getTime();
  const status: ErrorIssueStatus =
    rawStatus === "resolved" ? "resolved" : liveSnooze ? "snoozed" : "open";
  return {
    orgId: row.orgId,
    issueId: row.issueId,
    status,
    snoozedUntil: status === "snoozed" ? row.snoozedUntil : null,
    firstSeen: row.firstSeen,
    lastSeen: row.lastSeen,
    firstRelease: row.firstRelease,
    lastRelease: row.lastRelease,
    title: row.title,
    type: row.type,
    route: row.route,
    service: row.service,
  };
}

function statusCondition(status: ErrorIssueStatus, now: Date): SQL {
  if (status === "resolved") return sql`${errorIssues.status} = 'resolved'`;
  if (status === "snoozed") {
    return sql`(${errorIssues.status} = 'snoozed' AND ${errorIssues.snoozedUntil} > ${timestampText(now)}::timestamptz)`;
  }
  return sql`(${errorIssues.status} = 'open' OR (${errorIssues.status} = 'snoozed' AND (${errorIssues.snoozedUntil} IS NULL OR ${errorIssues.snoozedUntil} <= ${timestampText(now)}::timestamptz)))`;
}

/**
 * The Postgres side of the error read model: the catalog/state row and the whole list query
 * (search, filters and keyset) so a page can never be reordered by a ClickHouse count query.
 */
export function createPostgresErrorIssueStore(db: Database): ErrorIssueStore {
  function issueValues(occurrence: ErrorOccurrenceRecord, now: Date) {
    return {
      orgId: occurrence.orgId,
      issueId: occurrence.issueId,
      status: "open" as const,
      snoozedUntil: null,
      firstSeen: occurrence.timestamp,
      lastSeen: occurrence.timestamp,
      firstRelease: occurrence.release,
      lastRelease: occurrence.release,
      title: errorIssueTitle({ message: occurrence.message, route: occurrence.route }),
      type: occurrence.type,
      route: occurrence.route,
      service: occurrence.service,
      createdAt: now,
      updatedAt: now,
    };
  }

  return {
    async upsertFromOccurrence(occurrence: ErrorOccurrenceRecord, now: Date) {
      await db
        .insert(errorIssues)
        .values(issueValues(occurrence, now))
        .onConflictDoUpdate({
          target: [errorIssues.orgId, errorIssues.issueId],
          set: {
            // A new occurrence reopens resolved issues. A live snooze survives; an expired one
            // (or a malformed snoozed row without an end) becomes open.
            status: sql`CASE WHEN ${errorIssues.status} = 'snoozed' AND ${errorIssues.snoozedUntil} > ${timestampText(now)}::timestamptz THEN 'snoozed' ELSE 'open' END`,
            snoozedUntil: sql`CASE WHEN ${errorIssues.status} = 'snoozed' AND ${errorIssues.snoozedUntil} > ${timestampText(now)}::timestamptz THEN ${errorIssues.snoozedUntil} ELSE NULL END`,
            firstSeen: sql`LEAST(${errorIssues.firstSeen}, excluded.first_seen)`,
            lastSeen: sql`GREATEST(${errorIssues.lastSeen}, excluded.last_seen)`,
            firstRelease: sql`CASE WHEN excluded.first_seen < ${errorIssues.firstSeen} THEN excluded.first_release ELSE ${errorIssues.firstRelease} END`,
            lastRelease: sql`CASE WHEN excluded.last_seen >= ${errorIssues.lastSeen} THEN excluded.last_release ELSE ${errorIssues.lastRelease} END`,
            title: sql`CASE WHEN excluded.last_seen >= ${errorIssues.lastSeen} THEN excluded.title ELSE ${errorIssues.title} END`,
            type: occurrence.type,
            route: occurrence.route,
            service: occurrence.service,
            updatedAt: now,
          },
        });
    },

    async ensureFromOccurrence(occurrence: ErrorOccurrenceRecord, now: Date) {
      await db
        .insert(errorIssues)
        .values(issueValues(occurrence, now))
        .onConflictDoNothing({ target: [errorIssues.orgId, errorIssues.issueId] });
    },

    async list(filters: ErrorIssueFilters, page, now) {
      const conditions: SQL[] = [eq(errorIssues.orgId, filters.orgId)];
      if (filters.from) conditions.push(gte(errorIssues.lastSeen, filters.from));
      if (filters.to) conditions.push(lte(errorIssues.lastSeen, filters.to));
      if (filters.type) conditions.push(eq(errorIssues.type, filters.type));
      if (filters.route) conditions.push(eq(errorIssues.route, filters.route));
      // The release filter is the current/latest release (`lastRelease`), the value the UI shows.
      if (filters.release) conditions.push(eq(errorIssues.lastRelease, filters.release));
      if (filters.service) conditions.push(eq(errorIssues.service, filters.service));
      if (filters.status) conditions.push(statusCondition(filters.status, now));
      if (filters.q) {
        const pattern = `%${escapeLike(filters.q)}%`;
        conditions.push(
          or(
            ilike(errorIssues.title, pattern),
            ilike(errorIssues.type, pattern),
            ilike(errorIssues.route, pattern),
            ilike(errorIssues.service, pattern),
          ) as SQL,
        );
      }
      if (page.position) {
        const cursorAt = new Date(page.position.lastSeen).toISOString();
        conditions.push(
          sql`(${errorIssues.lastSeen} < ${cursorAt}::timestamptz OR (${errorIssues.lastSeen} = ${cursorAt}::timestamptz AND ${errorIssues.issueId} > ${page.position.issueId}))`,
        );
      }
      const rows = await db
        .select()
        .from(errorIssues)
        .where(and(...conditions))
        .orderBy(desc(errorIssues.lastSeen), asc(errorIssues.issueId))
        .limit(page.limit);
      return rows.map((row) => effectiveRow(row, now));
    },

    async get(orgId, issueId, now) {
      const rows = await db
        .select()
        .from(errorIssues)
        .where(and(eq(errorIssues.orgId, orgId), eq(errorIssues.issueId, issueId)))
        .limit(1);
      return rows[0] ? effectiveRow(rows[0], now) : null;
    },

    async updateStatus(orgId, issueId, update, now) {
      const rows = await db
        .update(errorIssues)
        .set({
          status: update.status,
          snoozedUntil: update.snoozedUntil,
          updatedAt: now,
        })
        .where(and(eq(errorIssues.orgId, orgId), eq(errorIssues.issueId, issueId)))
        .returning();
      return rows[0] ? effectiveRow(rows[0], now) : null;
    },
  };
}
