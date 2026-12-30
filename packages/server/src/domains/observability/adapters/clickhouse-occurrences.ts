import type { ClickHouseClient } from "@clickhouse/client";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../platform/swallowed";
import { createTracedClickHouseClient } from "../../../platform/tracing/clickhouse";
import type { ErrorIssueCounts, ErrorOccurrenceRecord, ErrorOccurrenceStore } from "../ports";

const NIL_SESSION_ID = "00000000-0000-0000-0000-000000000000";

function getClickHouseCredentials(): { username: string; password: string } {
  const username = process.env.CLICKHOUSE_USER;
  const password = process.env.CLICKHOUSE_PASSWORD;
  if (process.env.NODE_ENV === "production") {
    if (!username || !password) {
      throw new ServiceUnavailableError(
        "CLICKHOUSE_USER and CLICKHOUSE_PASSWORD are required in production",
      );
    }
    return { username, password };
  }
  return {
    username: username || "noname",
    password: password || "noname_dev",
  };
}

function createClient(): ClickHouseClient {
  const { username, password } = getClickHouseCredentials();
  return createTracedClickHouseClient({
    url: process.env.CLICKHOUSE_URL || "http://localhost:8123",
    username,
    password,
    database: process.env.CLICKHOUSE_DB || "app",
    request_timeout: 10_000,
  });
}

function toClickHouseTimestamp(value: Date): string {
  return value.toISOString().replace("T", " ").replace("Z", "");
}

function fromClickHouseTimestamp(value: string): Date {
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  return new Date(normalized.endsWith("Z") ? normalized : `${normalized}Z`);
}

function nullableText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.length > 0 ? text : null;
}

function jsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch (cause) {
    noteSwallowed("observability.error-occurrence-json", cause);
    return value;
  }
}

function toRow(occurrence: ErrorOccurrenceRecord) {
  return {
    occurrence_id: occurrence.occurrenceId,
    issue_id: occurrence.issueId,
    org_id: occurrence.orgId,
    user_id: occurrence.userId,
    session_id: occurrence.sessionId || NIL_SESSION_ID,
    trace_id: occurrence.traceId,
    span_id: occurrence.spanId,
    request_id: occurrence.requestId,
    timestamp: toClickHouseTimestamp(occurrence.timestamp),
    service: occurrence.service,
    source: occurrence.source,
    route: occurrence.route ?? "",
    type: occurrence.type,
    http_status: occurrence.httpStatus,
    message: occurrence.message,
    stack: occurrence.stack,
    breadcrumbs: JSON.stringify(occurrence.breadcrumbs),
    tags: JSON.stringify(occurrence.tags),
    url: occurrence.url,
    user_agent: occurrence.userAgent ?? "",
    count: occurrence.count,
    release: occurrence.release,
    environment: occurrence.environment,
  };
}

export function occurrenceRecordFromRow(row: Record<string, unknown>): ErrorOccurrenceRecord {
  const sessionId = String(row.session_id ?? NIL_SESSION_ID);
  const breadcrumbs = jsonValue(row.breadcrumbs);
  const tags = jsonValue(row.tags);
  return {
    occurrenceId: String(row.occurrence_id),
    issueId: String(row.issue_id),
    orgId: String(row.org_id),
    userId: String(row.user_id ?? ""),
    sessionId: sessionId === NIL_SESSION_ID ? "" : sessionId,
    traceId: String(row.trace_id ?? ""),
    spanId: String(row.span_id ?? ""),
    requestId: String(row.request_id ?? ""),
    timestamp: fromClickHouseTimestamp(String(row.timestamp)),
    service: String(row.service ?? ""),
    source: row.source as ErrorOccurrenceRecord["source"],
    route: nullableText(row.route),
    type: String(row.type ?? "error"),
    httpStatus:
      row.http_status === null || row.http_status === undefined ? null : Number(row.http_status),
    message: String(row.message ?? ""),
    stack: String(row.stack ?? ""),
    breadcrumbs: Array.isArray(breadcrumbs) ? breadcrumbs : [],
    tags:
      tags && typeof tags === "object" && !Array.isArray(tags)
        ? (tags as Record<string, unknown>)
        : {},
    url: nullableText(row.url),
    userAgent: nullableText(row.user_agent),
    count: Math.max(1, Number(row.count ?? 1)),
    release: String(row.release ?? ""),
    environment: String(row.environment ?? ""),
  };
}

/**
 * The ClickHouse implementation of the occurrence store. Insert is idempotent per
 * (org, issue, occurrence); queries read FINAL so duplicates from concurrent retries cannot
 * inflate counts or occurrences.
 */
export function createClickHouseErrorOccurrenceStore(): ErrorOccurrenceStore {
  // The client belongs to this store instance, not to module scope: every composition gets its
  // own lazy client and there is no process-global mutable singleton.
  let client: ClickHouseClient | null = null;
  const ensureClient = (): ClickHouseClient => {
    if (!client) client = createClient();
    return client;
  };

  return {
    async insert(occurrence) {
      const db = ensureClient();
      const existing = await db.query({
        query: `
          SELECT count() AS count
          FROM error_occurrences FINAL
          WHERE org_id = {orgId:String}
            AND issue_id = {issueId:String}
            AND occurrence_id = {occurrenceId:UUID}
        `,
        format: "JSONEachRow",
        query_params: {
          orgId: occurrence.orgId,
          issueId: occurrence.issueId,
          occurrenceId: occurrence.occurrenceId,
        },
      });
      const rows = await existing.json<{ count: string | number }>();
      if (Number(rows[0]?.count ?? 0) > 0) return false;
      await db.insert({
        table: "error_occurrences",
        values: [toRow(occurrence)],
        format: "JSONEachRow",
      });
      return true;
    },

    async countsForIssues(orgId, issueIds, window) {
      if (issueIds.length === 0) return {};
      const conditions = ["org_id = {orgId:String}", "issue_id IN {issueIds:Array(String)}"];
      const params: Record<string, unknown> = { orgId, issueIds };
      if (window.from) {
        conditions.push("timestamp >= {from:DateTime64(3)}");
        params.from = toClickHouseTimestamp(window.from);
      }
      if (window.to) {
        conditions.push("timestamp <= {to:DateTime64(3)}");
        params.to = toClickHouseTimestamp(window.to);
      }
      const result = await ensureClient().query({
        query: `
          SELECT
            issue_id AS issueId,
            count() AS occurrenceCount,
            uniqExactIf(toString(session_id), toString(session_id) != {nilSessionId:String}) AS sessionCount
          FROM error_occurrences FINAL
          WHERE ${conditions.join(" AND ")}
          GROUP BY issue_id
        `,
        format: "JSONEachRow",
        query_params: { ...params, nilSessionId: NIL_SESSION_ID },
      });
      const rows = await result.json<{
        issueId: string;
        occurrenceCount: string | number;
        sessionCount: string | number;
      }>();
      const out: Record<string, ErrorIssueCounts> = {};
      for (const row of rows) {
        out[String(row.issueId)] = {
          occurrenceCount: Number(row.occurrenceCount),
          sessionCount: Number(row.sessionCount),
        };
      }
      return out;
    },

    async listForIssue(orgId, issueId, options) {
      const conditions = ["org_id = {orgId:String}", "issue_id = {issueId:String}"];
      const params: Record<string, unknown> = { orgId, issueId, limit: options.limit };
      if (options.from) {
        conditions.push("timestamp >= {from:DateTime64(3)}");
        params.from = toClickHouseTimestamp(options.from);
      }
      if (options.to) {
        conditions.push("timestamp <= {to:DateTime64(3)}");
        params.to = toClickHouseTimestamp(options.to);
      }
      const result = await ensureClient().query({
        query: `
          SELECT
            toString(occurrence_id) AS occurrence_id,
            issue_id,
            org_id,
            user_id,
            toString(session_id) AS session_id,
            trace_id,
            span_id,
            request_id,
            timestamp,
            service,
            source,
            route,
            type,
            http_status,
            message,
            stack,
            breadcrumbs,
            tags,
            url,
            user_agent,
            count,
            release,
            environment
          FROM error_occurrences FINAL
          WHERE ${conditions.join(" AND ")}
          ORDER BY timestamp DESC, toString(occurrence_id) DESC
          LIMIT {limit:UInt32}
        `,
        format: "JSONEachRow",
        query_params: params,
      });
      const rows = await result.json<Record<string, unknown>>();
      return rows.map(occurrenceRecordFromRow);
    },
  };
}
