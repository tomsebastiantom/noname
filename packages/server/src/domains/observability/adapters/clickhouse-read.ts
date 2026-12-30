import type { ClickHouseClient } from "@clickhouse/client";
import { REQUEST_TRACE_SPAN_CAP } from "@noname/contracts";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../platform/swallowed";
import { createTracedClickHouseClient } from "../../../platform/tracing/clickhouse";
import type {
  ObservabilitySpanKind,
  ObservabilitySpanOutcome,
  ObservabilitySpanStatus,
} from "../../../platform/tracing/observability-spans";
import type { ErrorOccurrenceRecord } from "../ports";
import type {
  ObservabilityReadStore,
  ReplayChunkRecord,
  RequestSummaryRow,
  SessionAggregateRow,
  StoredSpanRow,
  TimelineStoreRow,
} from "../read-ports";
import { occurrenceRecordFromRow } from "./clickhouse-occurrences";

const NIL_SESSION_ID = "00000000-0000-0000-0000-000000000000";
const SESSION_UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
const ROOT_KEY_SQL =
  "if(isNull(parent_span_id) OR parent_span_id = '', toUInt8(0), toUInt8(1)), started_at, span_id";
/** Select traces involving one session first; callers then aggregate every span of those traces. */
const SESSION_TRACE_IDS_SQL =
  "trace_id IN (SELECT trace_id FROM observability_spans FINAL WHERE org_id = {orgId:String} AND started_at >= {from:DateTime64(3)} AND started_at <= {to:DateTime64(3)} AND expires_at > now64(3) AND lower(ifNull(session_id, '')) = {sessionId:String})";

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

function numberValue(value: unknown, fallback = 0): number {
  const parsed = Number(value ?? fallback);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function jsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch (cause) {
    noteSwallowed("observability.read-json", cause);
    return {};
  }
}

function stringAttributes(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(jsonObject(value))) {
    if (typeof entry === "string") out[key] = entry;
    else if (typeof entry === "number" || typeof entry === "boolean") out[key] = String(entry);
  }
  return out;
}

function outcomeValue(value: unknown): "ok" | "error" | "rejected" {
  return value === "error" || value === "rejected" ? value : "ok";
}

function statusValue(value: unknown): "ok" | "error" {
  return value === "error" ? "error" : "ok";
}

type Queryable = Pick<ClickHouseClient, "query">;

type SessionQuery = {
  orgId: string;
  window: { from: Date; to: Date };
  sessionId?: string | null;
  userIds?: readonly string[] | null;
  direction: "after" | "before";
  key: readonly [string, string] | null;
  limit: number;
};

async function querySessions(db: Queryable, query: SessionQuery): Promise<SessionAggregateRow[]> {
  const params: Record<string, unknown> = {
    orgId: query.orgId,
    from: toClickHouseTimestamp(query.window.from),
    to: toClickHouseTimestamp(query.window.to),
    nilSessionId: NIL_SESSION_ID,
    sessionUuidPattern: SESSION_UUID_PATTERN,
    limit: query.limit,
  };
  const spanSessionCondition = query.sessionId
    ? "AND lower(ifNull(session_id, '')) = {sessionId:String}"
    : "";
  if (query.sessionId) params.sessionId = query.sessionId;

  const outer: string[] = ["1"];
  if (query.sessionId) outer.push("sessionId = {sessionId:String}");
  if (query.userIds && query.userIds.length > 0) {
    outer.push("ifNull(userId, '') IN {userIds:Array(String)}");
    params.userIds = [...query.userIds];
  }
  if (query.key) {
    const boundaryAt = toClickHouseTimestamp(new Date(query.key[0]));
    const boundarySessionId = query.key[1];
    params.boundaryAt = boundaryAt;
    params.boundarySessionId = boundarySessionId;
    const operator = query.direction === "after" ? "<" : ">";
    outer.push(
      `(lastTimestamp ${operator} toDateTime64({boundaryAt:String}, 3) OR (lastTimestamp = toDateTime64({boundaryAt:String}, 3) AND sessionId ${operator} {boundarySessionId:String}))`,
    );
  }
  const order = query.direction === "after" ? "DESC" : "ASC";

  const sql = `
    SELECT * FROM (
      SELECT
        sessionId,
        min(firstTs) AS firstTimestamp,
        max(lastTs) AS lastTimestamp,
        sum(eventCount) AS eventCount,
        sum(pageCount) AS pageCount,
        sum(errorCount) AS errorCount,
        sum(requestCount) AS requestCount,
        nullIf(
          argMaxIf(userId, tuple(verified, userIdAt), userId != ''),
          ''
        ) AS userId
      FROM (
        SELECT
          toString(session_id) AS sessionId,
          min(timestamp) AS firstTs,
          max(timestamp) AS lastTs,
          countIf(
            event_type NOT IN ('session_replay.chunk', 'frontend.error')
          ) AS eventCount,
          uniqExactIf(
            toString(ifNull(page_key, '')),
            event_type NOT IN ('session_replay.chunk', 'frontend.error')
              AND ifNull(page_key, '') != ''
          ) AS pageCount,
          toUInt64(0) AS errorCount,
          toUInt64(0) AS requestCount,
          argMaxIf(
            JSONExtractString(meta, 'userId'),
            timestamp,
            JSONExtractString(meta, 'userId') != ''
          ) AS userId,
          toUInt8(0) AS verified,
          maxIf(timestamp, JSONExtractString(meta, 'userId') != '') AS userIdAt
        FROM analytics_events
        WHERE org_id = {orgId:String}
          AND toString(session_id) != {nilSessionId:String}
          AND timestamp >= {from:DateTime64(3)}
          AND timestamp <= {to:DateTime64(3)}
        GROUP BY session_id

        UNION ALL

        SELECT
          toString(session_id) AS sessionId,
          min(timestamp) AS firstTs,
          max(timestamp) AS lastTs,
          toUInt64(0) AS eventCount,
          toUInt64(0) AS pageCount,
          count() AS errorCount,
          toUInt64(0) AS requestCount,
          argMaxIf(user_id, timestamp, user_id != '') AS userId,
          toUInt8(1) AS verified,
          maxIf(timestamp, user_id != '') AS userIdAt
        FROM error_occurrences FINAL
        WHERE org_id = {orgId:String}
          AND toString(session_id) != {nilSessionId:String}
          AND timestamp >= {from:DateTime64(3)}
          AND timestamp <= {to:DateTime64(3)}
        GROUP BY session_id

        UNION ALL

        SELECT
          lower(ifNull(session_id, '')) AS sessionId,
          min(started_at) AS firstTs,
          max(started_at) AS lastTs,
          toUInt64(0) AS eventCount,
          toUInt64(0) AS pageCount,
          toUInt64(0) AS errorCount,
          uniqExact(trace_id) AS requestCount,
          argMaxIf(
            toString(user_id),
            started_at,
            user_id IS NOT NULL AND user_id != ''
          ) AS userId,
          toUInt8(1) AS verified,
          maxIf(started_at, user_id IS NOT NULL AND user_id != '') AS userIdAt
        FROM observability_spans FINAL
        WHERE org_id = {orgId:String}
          AND session_id IS NOT NULL
          AND lower(ifNull(session_id, '')) != {nilSessionId:String}
          AND match(lower(ifNull(session_id, '')), {sessionUuidPattern:String})
          AND started_at >= {from:DateTime64(3)}
          AND started_at <= {to:DateTime64(3)}
          AND expires_at > now64(3)
          ${spanSessionCondition}
        GROUP BY sessionId
      )
      GROUP BY sessionId
    )
    WHERE ${outer.join(" AND ")}
    ORDER BY lastTimestamp ${order}, sessionId ${order}
    LIMIT {limit:UInt32}
  `;
  const result = await db.query({
    query: sql,
    format: "JSONEachRow",
    query_params: params,
  });
  const rows = await result.json<Record<string, unknown>>();
  return rows.map((row) => ({
    sessionId: String(row.sessionId).toLowerCase(),
    userId: nullableText(row.userId),
    firstTimestamp: fromClickHouseTimestamp(String(row.firstTimestamp)),
    lastTimestamp: fromClickHouseTimestamp(String(row.lastTimestamp)),
    eventCount: numberValue(row.eventCount),
    pageCount: numberValue(row.pageCount),
    errorCount: numberValue(row.errorCount),
    requestCount: numberValue(row.requestCount),
  }));
}

function mapTimelineRow(row: Record<string, unknown>): TimelineStoreRow {
  const kind = String(row.kind);
  const timestamp = fromClickHouseTimestamp(String(row.timestamp));
  const id = String(row.id);
  if (kind === "event") {
    return {
      kind: "event",
      id,
      timestamp,
      eventType: String(row.eventType ?? ""),
      pageKey: nullableText(row.pageKey),
    };
  }
  if (kind === "error") {
    return {
      kind: "error",
      id,
      timestamp,
      issueId: String(row.issueId ?? ""),
      type: String(row.errorType ?? "error"),
      message: String(row.message ?? ""),
      service: String(row.service ?? ""),
      route: nullableText(row.route),
      httpStatus: row.httpStatus == null ? null : numberValue(row.httpStatus, 0),
      traceId: nullableText(row.traceId),
    };
  }
  return {
    kind: "request",
    id,
    timestamp,
    traceId: String(row.traceId ?? id),
    rootName: String(row.rootName ?? ""),
    rootService: String(row.rootService ?? ""),
    route: nullableText(row.route),
    outcome: outcomeValue(row.outcome),
    durationMs: numberValue(row.durationMs),
    spanCount: numberValue(row.spanCount),
  };
}

function mapRequestSummaryRow(row: Record<string, unknown>): RequestSummaryRow {
  return {
    traceId: String(row.traceId),
    rootSpanId: String(row.rootSpanId),
    rootName: String(row.rootName ?? ""),
    rootService: String(row.rootService ?? ""),
    route: nullableText(row.route),
    outcome: outcomeValue(row.outcome),
    status: statusValue(row.status),
    startTime: fromClickHouseTimestamp(String(row.startTime)),
    durationMs: numberValue(row.durationMs),
    spanCount: numberValue(row.spanCount),
    sessionId: nullableText(row.sessionId),
    userId: nullableText(row.userId),
    requestId: nullableText(row.requestId),
  };
}

export function createClickHouseObservabilityReadStore(
  injected?: ClickHouseClient,
): ObservabilityReadStore {
  // The client belongs to this store instance, not to module scope: every composition gets its
  // own lazy client and there is no process-global mutable singleton.
  let client: ClickHouseClient | null = injected ?? null;
  const ensureClient = (): ClickHouseClient => {
    if (!client) client = createClient();
    return client;
  };
  const db = (): Queryable => ensureClient();

  async function queryRequestSummaries(params: {
    orgId: string;
    window: { from: Date; to: Date };
    sessionId?: string | null;
    traceId?: string | null;
    outcome?: "ok" | "error" | "rejected" | null;
    route?: string | null;
    minDurationMs?: number | null;
    maxDurationMs?: number | null;
    direction: "after" | "before";
    key: readonly [string, string] | null;
    limit: number;
  }): Promise<RequestSummaryRow[]> {
    const queryParams: Record<string, unknown> = {
      orgId: params.orgId,
      from: toClickHouseTimestamp(params.window.from),
      to: toClickHouseTimestamp(params.window.to),
      limit: params.limit,
    };
    const inner: string[] = [
      "org_id = {orgId:String}",
      "started_at >= {from:DateTime64(3)}",
      "started_at <= {to:DateTime64(3)}",
      "expires_at > now64(3)",
    ];
    if (params.sessionId) {
      // Select the traces that contain this session first, then aggregate every span of those
      // traces: a server/worker child span may carry no session of its own and must still count.
      inner.push(SESSION_TRACE_IDS_SQL);
      queryParams.sessionId = params.sessionId;
    }
    if (params.traceId) {
      inner.push("trace_id = {traceId:String}");
      queryParams.traceId = params.traceId;
    }
    const outer: string[] = ["1"];
    if (params.outcome) {
      outer.push("outcome = {outcome:String}");
      queryParams.outcome = params.outcome;
    }
    if (params.route) {
      outer.push("route = {route:String}");
      queryParams.route = params.route;
    }
    if (params.minDurationMs != null) {
      outer.push("durationMs >= {minDurationMs:Int64}");
      queryParams.minDurationMs = params.minDurationMs;
    }
    if (params.maxDurationMs != null) {
      outer.push("durationMs <= {maxDurationMs:Int64}");
      queryParams.maxDurationMs = params.maxDurationMs;
    }
    if (params.key) {
      queryParams.boundaryAt = toClickHouseTimestamp(new Date(params.key[0]));
      queryParams.boundaryTraceId = params.key[1];
      const operator = params.direction === "after" ? "<" : ">";
      outer.push(
        `(startTime ${operator} toDateTime64({boundaryAt:String}, 3) OR (startTime = toDateTime64({boundaryAt:String}, 3) AND traceId ${operator} {boundaryTraceId:String}))`,
      );
    }
    const order = params.direction === "after" ? "DESC" : "ASC";
    const sql = `
      SELECT * FROM (
        SELECT
          trace_id AS traceId,
          min(started_at) AS startTime,
          max(toUnixTimestamp64Milli(started_at) + toInt64(duration_ms))
            - min(toUnixTimestamp64Milli(started_at)) AS durationMs,
          argMin(span_id, (${ROOT_KEY_SQL})) AS rootSpanId,
          argMin(name, (${ROOT_KEY_SQL})) AS rootName,
          argMin(service, (${ROOT_KEY_SQL})) AS rootService,
          coalesce(
            argMin(route, (${ROOT_KEY_SQL})),
            argMinIf(route, (started_at, span_id), route IS NOT NULL AND route != '')
          ) AS route,
          multiIf(
            max(outcome = 'error') = 1, 'error',
            max(outcome = 'rejected') = 1, 'rejected',
            'ok'
          ) AS outcome,
          if(max(status = 'error') = 1, 'error', 'ok') AS status,
          uniqExact(span_id) AS spanCount,
          argMinIf(
            lower(ifNull(session_id, '')),
            (started_at, span_id),
            session_id IS NOT NULL AND session_id != ''
          ) AS sessionId,
          argMinIf(user_id, (started_at, span_id), user_id IS NOT NULL AND user_id != '') AS userId,
          argMinIf(
            request_id,
            (started_at, span_id),
            request_id IS NOT NULL AND request_id != ''
          ) AS requestId
        FROM observability_spans FINAL
        WHERE ${inner.join(" AND ")}
        GROUP BY trace_id
      )
      WHERE ${outer.join(" AND ")}
      ORDER BY startTime ${order}, traceId ${order}
      LIMIT {limit:UInt32}
    `;
    const result = await db().query({
      query: sql,
      format: "JSONEachRow",
      query_params: queryParams,
    });
    const rows = await result.json<Record<string, unknown>>();
    return rows.map(mapRequestSummaryRow);
  }

  return {
    async listSessions(query) {
      return querySessions(db(), query);
    },

    async getSession({ orgId, sessionId, window }) {
      const rows = await querySessions(db(), {
        orgId,
        window,
        sessionId,
        direction: "after",
        key: null,
        limit: 1,
      });
      return rows[0] ?? null;
    },

    async sessionRecordings(orgId, sessionIds) {
      if (sessionIds.length === 0) return {};
      const result = await db().query({
        query: `
          SELECT
            toString(session_id) AS sessionId,
            count() AS chunkCount
          FROM analytics_events
          WHERE org_id = {orgId:String}
            AND event_type = 'session_replay.chunk'
            AND toString(session_id) IN {sessionIds:Array(String)}
          GROUP BY session_id
        `,
        format: "JSONEachRow",
        query_params: { orgId, sessionIds: [...sessionIds] },
      });
      const rows = await result.json<{ sessionId: string; chunkCount: string | number }>();
      const out: Record<string, boolean> = {};
      for (const row of rows)
        out[String(row.sessionId).toLowerCase()] = numberValue(row.chunkCount) > 0;
      return out;
    },

    async sessionReplayChunks(orgId, sessionId) {
      const result = await db().query({
        query: `
          SELECT
            toString(event_id) AS eventId,
            timestamp AS timestamp,
            nullIf(JSONExtractString(meta, 'storageKey'), '') AS storageKey,
            nullIf(JSONExtractString(meta, 'bytes'), '') AS bytes
          FROM analytics_events
          WHERE org_id = {orgId:String}
            AND event_type = 'session_replay.chunk'
            AND toString(session_id) = {sessionId:String}
          ORDER BY timestamp ASC, toString(event_id) ASC
        `,
        format: "JSONEachRow",
        query_params: { orgId, sessionId },
      });
      const rows = await result.json<Record<string, unknown>>();
      return rows.map<ReplayChunkRecord>((row) => {
        const bytes =
          row.bytes === null || row.bytes === undefined ? Number.NaN : Number(row.bytes);
        return {
          eventId: String(row.eventId),
          timestamp: fromClickHouseTimestamp(String(row.timestamp)),
          storageKey: nullableText(row.storageKey),
          bytes: Number.isFinite(bytes) && bytes >= 0 ? bytes : null,
        };
      });
    },

    async sessionTimeline({ orgId, sessionId, window, includeRequests, direction, key, limit }) {
      const params: Record<string, unknown> = {
        orgId,
        sessionId,
        from: toClickHouseTimestamp(window.from),
        to: toClickHouseTimestamp(window.to),
        limit,
      };
      const outer: string[] = [];
      if (!includeRequests) outer.push("kind != 'request'");
      if (key) {
        params.boundaryTs = toClickHouseTimestamp(new Date(key[0]));
        params.boundaryRank = key[1];
        params.boundaryId = key[2];
        const operator = direction === "after" ? ">" : "<";
        outer.push(
          `(timestamp, kindRank, id) ${operator} (toDateTime64({boundaryTs:String}, 3), {boundaryRank:UInt8}, {boundaryId:String})`,
        );
      }
      const where = outer.length > 0 ? `WHERE ${outer.join(" AND ")}` : "";
      const order = direction === "after" ? "ASC" : "DESC";
      const rootArg = `(${ROOT_KEY_SQL})`;
      const sql = `
        SELECT * FROM (
          SELECT
            'event' AS kind,
            toString(event_id) AS id,
            min(timestamp) AS timestamp,
            toUInt8(0) AS kindRank,
            toString(any(event_type)) AS eventType,
            any(page_key) AS pageKey,
            '' AS issueId,
            '' AS errorType,
            '' AS message,
            '' AS service,
            toNullable('') AS route,
            toNullable(toUInt16(0)) AS httpStatus,
            '' AS traceId,
            '' AS rootName,
            '' AS rootService,
            '' AS outcome,
            toInt64(0) AS durationMs,
            toUInt64(0) AS spanCount
          FROM analytics_events
          WHERE org_id = {orgId:String}
            AND toString(session_id) = {sessionId:String}
            AND timestamp >= {from:DateTime64(3)}
            AND timestamp <= {to:DateTime64(3)}
            AND event_type NOT IN ('session_replay.chunk', 'frontend.error')
          GROUP BY event_id

          UNION ALL

          SELECT
            'error' AS kind,
            toString(occurrence_id) AS id,
            timestamp AS timestamp,
            toUInt8(1) AS kindRank,
            '' AS eventType,
            toNullable('') AS pageKey,
            issue_id AS issueId,
            type AS errorType,
            message AS message,
            toString(service) AS service,
            toNullable(route) AS route,
            http_status AS httpStatus,
            trace_id AS traceId,
            '' AS rootName,
            '' AS rootService,
            '' AS outcome,
            toInt64(0) AS durationMs,
            toUInt64(0) AS spanCount
          FROM error_occurrences FINAL
          WHERE org_id = {orgId:String}
            AND toString(session_id) = {sessionId:String}
            AND timestamp >= {from:DateTime64(3)}
            AND timestamp <= {to:DateTime64(3)}

          UNION ALL

          SELECT
            'request' AS kind,
            toString(trace_id) AS id,
            min(started_at) AS timestamp,
            toUInt8(2) AS kindRank,
            '' AS eventType,
            toNullable('') AS pageKey,
            '' AS issueId,
            '' AS errorType,
            '' AS message,
            '' AS service,
            coalesce(
              argMin(route, ${rootArg}),
              argMinIf(route, (started_at, span_id), route IS NOT NULL AND route != '')
            ) AS route,
            toNullable(toUInt16(0)) AS httpStatus,
            toString(trace_id) AS traceId,
            argMin(name, ${rootArg}) AS rootName,
            argMin(service, ${rootArg}) AS rootService,
            multiIf(
              max(outcome = 'error') = 1, 'error',
              max(outcome = 'rejected') = 1, 'rejected',
              'ok'
            ) AS outcome,
            max(toUnixTimestamp64Milli(started_at) + toInt64(duration_ms))
              - min(toUnixTimestamp64Milli(started_at)) AS durationMs,
            uniqExact(span_id) AS spanCount
          FROM observability_spans FINAL
          WHERE org_id = {orgId:String}
            AND ${SESSION_TRACE_IDS_SQL}
            AND started_at >= {from:DateTime64(3)}
            AND started_at <= {to:DateTime64(3)}
            AND expires_at > now64(3)
          GROUP BY trace_id
        )
        ${where}
        ORDER BY timestamp ${order}, kindRank ${order}, id ${order}
        LIMIT {limit:UInt32}
      `;
      const result = await db().query({
        query: sql,
        format: "JSONEachRow",
        query_params: params,
      });
      const rows = await result.json<Record<string, unknown>>();
      return rows.map(mapTimelineRow);
    },

    async sessionOccurrences({ orgId, sessionId, window, direction, key, limit }) {
      const params: Record<string, unknown> = {
        orgId,
        sessionId,
        from: toClickHouseTimestamp(window.from),
        to: toClickHouseTimestamp(window.to),
        limit,
      };
      const conditions = [
        "org_id = {orgId:String}",
        "toString(session_id) = {sessionId:String}",
        "timestamp >= {from:DateTime64(3)}",
        "timestamp <= {to:DateTime64(3)}",
      ];
      if (key) {
        params.boundaryTs = toClickHouseTimestamp(new Date(key[0]));
        params.boundaryId = key[1];
        const operator = direction === "after" ? "<" : ">";
        conditions.push(
          `(timestamp ${operator} toDateTime64({boundaryTs:String}, 3) OR (timestamp = toDateTime64({boundaryTs:String}, 3) AND toString(occurrence_id) ${operator} {boundaryId:String}))`,
        );
      }
      const order = direction === "after" ? "DESC" : "ASC";
      const result = await db().query({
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
          ORDER BY timestamp ${order}, toString(occurrence_id) ${order}
          LIMIT {limit:UInt32}
        `,
        format: "JSONEachRow",
        query_params: params,
      });
      const rows = await result.json<Record<string, unknown>>();
      return rows.map(occurrenceRecordFromRow) as ErrorOccurrenceRecord[];
    },

    async listRequestSummaries(query) {
      return queryRequestSummaries({
        ...query,
        sessionId: query.sessionId ?? null,
        traceId: query.traceId ?? null,
        outcome: query.outcome ?? null,
        route: query.route ?? null,
        minDurationMs: query.minDurationMs ?? null,
        maxDurationMs: query.maxDurationMs ?? null,
      });
    },

    async getRequestTrace({ orgId, traceId, window }) {
      const from = window?.from ?? new Date(0);
      const to = window?.to ?? new Date("2100-01-01T00:00:00.000Z");
      const summaries = await queryRequestSummaries({
        orgId,
        window: { from, to },
        traceId,
        direction: "after",
        key: null,
        limit: 1,
      });
      const summary = summaries[0];
      if (!summary) return null;
      const params: Record<string, unknown> = {
        orgId,
        traceId,
        from: toClickHouseTimestamp(from),
        to: toClickHouseTimestamp(to),
        limit: REQUEST_TRACE_SPAN_CAP + 1,
      };
      const result = await db().query({
        query: `
          SELECT
            trace_id,
            span_id,
            parent_span_id,
            service,
            kind,
            name,
            started_at,
            duration_ms,
            status,
            outcome,
            route,
            request_id,
            session_id,
            user_id,
            attributes_json
          FROM observability_spans FINAL
          WHERE org_id = {orgId:String}
            AND trace_id = {traceId:String}
            AND started_at >= {from:DateTime64(3)}
            AND started_at <= {to:DateTime64(3)}
            AND expires_at > now64(3)
          ORDER BY started_at ASC, span_id ASC
          LIMIT {limit:UInt32}
        `,
        format: "JSONEachRow",
        query_params: params,
      });
      const rows = await result.json<Record<string, unknown>>();
      const spans = rows.map<StoredSpanRow>((row) => ({
        traceId: String(row.trace_id),
        spanId: String(row.span_id),
        parentSpanId: nullableText(row.parent_span_id),
        service: String(row.service ?? ""),
        kind: String(row.kind ?? "internal") as ObservabilitySpanKind,
        name: String(row.name ?? ""),
        startTime: fromClickHouseTimestamp(String(row.started_at)),
        durationMs: numberValue(row.duration_ms),
        status: String(row.status ?? "ok") as ObservabilitySpanStatus,
        outcome: outcomeValue(row.outcome) as ObservabilitySpanOutcome,
        route: nullableText(row.route),
        requestId: nullableText(row.request_id),
        sessionId: nullableText(row.session_id),
        userId: nullableText(row.user_id),
        attributes: stringAttributes(row.attributes_json),
      }));
      return { summary, spans, totalSpanCount: summary.spanCount };
    },
  };
}
