import type { ClickHouseClient } from "@clickhouse/client";
import { createClient } from "@clickhouse/client";
import { coerceScalarString } from "@noname/shared";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../platform/swallowed";
import { clickHouseTracer } from "../../../platform/tracing/clickhouse";
import type {
  AnalyticsEventDTO,
  AnalyticsGroupBy,
  AnalyticsPersonSummary,
  AnalyticsSessionSummary,
  AnalyticsStorage,
  ErrorIssue,
  ErrorIssueFilters,
  EventQueryFilters,
  ReplaySessionIdentity,
  ReplayUserFilter,
  SegmentEventsInput,
  SegmentEventsResult,
} from "../ports";
import { errorIssueTitle } from "../error-issues";
import { MIGRATIONS_DIR, readMigrations } from "./clickhouse-migrations";

function aggregateGroupColumn(groupBy: AnalyticsGroupBy | undefined): string {
  switch (groupBy) {
    case "sessionId":
      return "session_id";
    case "schemaId":
      return "schema_id";
    case "variantId":
      return "variant_id";
    case "audienceKey":
      return "audience_key";
    case "audienceDefinitionVersion":
      return "audience_type_version";
    case "bindingId":
      return "binding_id";
    case "bindingVersion":
      return "binding_version";
    case "decisionId":
      return "decision_id";
    case "pageKey":
      return "page_key";
    case "locale":
      return "locale";
    default:
      return "event_type";
  }
}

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

function getClickHouseClient(): ClickHouseClient {
  const url = process.env.CLICKHOUSE_URL || "http://localhost:8123";
  const { username, password } = getClickHouseCredentials();
  return createClient({
    url,
    username,
    password,
    database: process.env.CLICKHOUSE_DB || "app",
    request_timeout: 10_000,
    tracer: clickHouseTracer(),
  });
}

/**
 * The adapter's process-wide state, in one place: the client is a connection pool and the state.readiness snapshot is what `/health` reports, so both outlive a
 * request — but they are one mutable thing, not three scattered `let`s.
 */
type ClickHouseState = {
  client: ClickHouseClient | null;
  readiness: ClickHouseReadiness;
  /** The schema version the running API found, so `/health` can say "behind" instead of only "not ready". */
  schema: ClickHouseSchemaStatus | null;
  ensureLoop: Promise<boolean> | null;
};

const state: ClickHouseState = {
  client: null,
  readiness: { ready: false, lastError: null, attempts: 0 },
  schema: null,
  ensureLoop: null,
};

/**
 * What schema the API found, read from the migration journal the deploy step writes.
 *
 * Why here: ClickHouse has no transactional DDL, so the API must not migrate (see {@link ensureClickHouseTable}). But "the API works and analytics are silently
 * empty" was the failure nobody could see — the readiness line only said "not ready". Reporting applied-vs-declared turns that into one readable line in `/health`
 * and the boot log, naming the command a human runs (locally) or the Job the pipeline runs (cluster).
 */
export type ClickHouseSchemaStatus = {
  /** The newest migration file the code declares (`0002_…`), or `(none)` when the directory is empty. */
  head: string;
  /** How many migration files are applied. */
  applied: number;
  /** How many the code declares. */
  total: number;
  /** File names not yet recorded in `schema_migrations`; empty means the schema is at head. */
  pending: string[];
};

async function readClickHouseSchemaStatus(
  client: ClickHouseClient,
): Promise<ClickHouseSchemaStatus> {
  const migrations = readMigrations(MIGRATIONS_DIR);
  const head = migrations.at(-1)?.version ?? "(none)";
  let applied = new Set<string>();
  try {
    const result = await client.query({
      query: "SELECT version FROM schema_migrations",
      format: "JSONEachRow",
    });
    applied = new Set(((await result.json()) as { version: string }[]).map((row) => row.version));
  } catch (error) {
    // No journal table yet: a database that has never been migrated. Not an error ? the report says so, and the
    // swallowed-cause log keeps the reason instead of dropping it.
    noteSwallowed("analytics.clickhouse-schema", error);
  }
  const pending = migrations
    .filter((migration) => !applied.has(migration.version))
    .map((migration) => migration.version);
  return { head, applied: applied.size, total: migrations.length, pending };
}

/** The schema snapshot `/health` reports (null until the first successful probe). */
export function getClickHouseSchemaStatus(): ClickHouseSchemaStatus | null {
  return state.schema ? { ...state.schema, pending: [...state.schema.pending] } : null;
}

/**
 * Readiness probe only — the API issues **no** ClickHouse DDL (SRV-DO-08). The schema is applied by `packages/server/clickhouse/migrate.ts` in a deploy step before
 * the API starts (the `clickhouse-migrate` Job; `pnpm clickhouse:migrate` locally), because ClickHouse has no transactional DDL and boot-time DDL races between
 * replicas.
 */
export async function ensureClickHouseTable(): Promise<void> {
  if (!state.client) state.client = getClickHouseClient();
  // A read is the honest probe: if the table is missing this throws and readiness reports it, without this process ever altering the schema.
  await state.client.query({
    query: "SELECT 1 FROM analytics_events LIMIT 1",
    format: "JSONEachRow",
  });
}

export type ClickHouseReadiness = {
  ready: boolean;
  lastError: string | null;
  attempts: number;
};

/** Readiness is reported through `/health`; it must never gate application boot. */
export function getClickHouseReadiness(): ClickHouseReadiness {
  return { ...state.readiness };
}

/**
 * Analytics is a sink, not a dependency of serving traffic. A ClickHouse outage
 * must not stop the API from booting, nor make every replica crash-loop.
 * Ensures the schema opportunistically in the background, retrying until it
 * succeeds (or until CLICKHOUSE_ENSURE_MAX_ATTEMPTS, when set).
 */
export function startClickHouseEnsure(): Promise<boolean> {
  if (state.ensureLoop) return state.ensureLoop;
  const retryMs = Number(process.env.CLICKHOUSE_ENSURE_RETRY_MS) || 15_000;
  const maxAttempts = Number(process.env.CLICKHOUSE_ENSURE_MAX_ATTEMPTS) || 0;

  state.ensureLoop = (async () => {
    for (;;) {
      state.readiness = { ...state.readiness, attempts: state.readiness.attempts + 1 };
      try {
        await ensureClickHouseTable();
        state.readiness = { ready: true, lastError: null, attempts: state.readiness.attempts };
        // One extra read, once: which schema the deploy step left behind. A behind schema is a warning,
        // not a failure — the product serves without analytics, but it must never be silent.
        state.schema = await readClickHouseSchemaStatus(state.client as ClickHouseClient).catch(
          (error: unknown) => {
            // The table read succeeded but the journal could not be read; readiness is still true, the schema
            // report stays null, and the reason is recorded rather than dropped.
            noteSwallowed("analytics.clickhouse-schema-status", error);
            return null;
          },
        );
        const schema = state.schema;
        if (schema) {
          console.log(
            `[analytics] ClickHouse schema head=${schema.head} applied=${schema.applied}/${schema.total}${
              schema.pending.length === 0 ? "" : ` pending=${schema.pending.join(", ")}`
            }`,
          );
          if (schema.pending.length > 0) {
            console.warn(
              "[analytics] ClickHouse schema is behind the code — run the schema step before serving analytics: " +
                "`pnpm clickhouse:migrate` (the cluster runs the clickhouse-migrate Job).",
            );
          }
        }
        return true;
      } catch (error) {
        state.readiness = {
          ready: false,
          lastError: error instanceof Error ? error.message : String(error),
          attempts: state.readiness.attempts,
        };
        console.error(
          `[analytics] ClickHouse not ready (attempt ${state.readiness.attempts}): ${state.readiness.lastError}`,
        );
        if (maxAttempts > 0 && state.readiness.attempts >= maxAttempts) return false;
        await new Promise((resolve) => setTimeout(resolve, retryMs));
      }
    }
  })();

  return state.ensureLoop;
}

function toClickHouseTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().replace("T", " ").replace("Z", "");
}

/** ClickHouse returns DateTime64 as "YYYY-MM-DD HH:MM:SS.sss" in UTC; the API cursor uses ISO instants. */
function fromClickHouseTimestamp(value: string): string {
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  return new Date(normalized.endsWith("Z") ? normalized : `${normalized}Z`).toISOString();
}

function uuidOrNull(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  return value;
}

function stringOrNull(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized || null;
}

/** ClickHouse `session_id` is non-nullable UUID — use nil UUID when absent. */
function sessionIdForRow(value: string | null | undefined): string {
  return uuidOrNull(value) ?? "00000000-0000-0000-0000-000000000000";
}

const NIL_SESSION_ID = "00000000-0000-0000-0000-000000000000";
const REPLAY_CHUNK_EVENT_TYPE = "session_replay.chunk";

/** A sweep reads one org's replay rows in one pass; the cap keeps a pathological org from OOM-ing the API. */
const REPLAY_ROW_SCAN_LIMIT = 200_000;

/** Bounded `IN (...)` per mutation: a proxy will not carry 200k uuids, and neither will the ClickHouse URL. */
const REPLAY_DELETE_BATCH = 5_000;

function userMatchConditions(filter: ReplayUserFilter): {
  sql: string;
  params: Record<string, string>;
} {
  const parts: string[] = [];
  const params: Record<string, string> = {};
  if (filter.userId) {
    parts.push(`JSONExtractString(meta, 'userId') = {userId:String}`);
    params.userId = filter.userId;
  }
  if (filter.userEmail) {
    parts.push(`lower(JSONExtractString(meta, 'userEmail')) = {userEmail:String}`);
    params.userEmail = filter.userEmail.toLowerCase();
  }
  return { sql: parts.join(" OR "), params };
}

type EventConditionFilters = Omit<EventQueryFilters, "order" | "cursor" | "limit">;

/**
 * The one WHERE builder for every event read.
 *
 * Events, summaries and breakdowns used to grow their own partial filter lists; a filter could then move a chart
 * and leave its table behind. Every dimension now travels through this function, and the route's
 * `excludeEventTypes` is the only storage-internal exclusion (replay chunk bookkeeping).
 */
function eventFilterConditions(filters: EventConditionFilters): {
  conditions: string[];
  params: Record<string, unknown>;
} {
  const conditions: string[] = [];
  const params: Record<string, unknown> = {};
  if (filters.orgId) {
    conditions.push("org_id = {orgId:String}");
    params.orgId = filters.orgId;
  }
  if (filters.eventType) {
    conditions.push("event_type = {eventType:String}");
    params.eventType = filters.eventType;
  }
  if (filters.eventSource) {
    conditions.push("event_source = {eventSource:String}");
    params.eventSource = filters.eventSource;
  }
  if (filters.excludeEventTypes && filters.excludeEventTypes.length > 0) {
    conditions.push("event_type NOT IN {excludeEventTypes:Array(String)}");
    params.excludeEventTypes = filters.excludeEventTypes;
  }
  if (filters.from) {
    conditions.push("timestamp >= {from:DateTime64(3)}");
    params.from = toClickHouseTimestamp(filters.from);
  }
  if (filters.to) {
    conditions.push("timestamp <= {to:DateTime64(3)}");
    params.to = toClickHouseTimestamp(filters.to);
  }
  if (filters.sessionId) {
    conditions.push("session_id = {sessionId:String}");
    params.sessionId = filters.sessionId;
  }
  if (filters.sessionIds && filters.sessionIds.length > 0) {
    conditions.push("session_id IN {sessionIds:Array(String)}");
    params.sessionIds = filters.sessionIds;
  }
  if (filters.traceId) {
    conditions.push("JSONExtractString(meta, 'traceId') = {traceId:String}");
    params.traceId = filters.traceId;
  }
  if (filters.issueFingerprint) {
    conditions.push("JSONExtractString(meta, 'issueFingerprint') = {issueFingerprint:String}");
    params.issueFingerprint = filters.issueFingerprint;
  }
  if (filters.schemaId) {
    conditions.push("schema_id = {schemaId:String}");
    params.schemaId = filters.schemaId;
  }
  if (filters.variantId) {
    conditions.push("variant_id = {variantId:String}");
    params.variantId = filters.variantId;
  }
  if (filters.audienceKey) {
    conditions.push("audience_key = {audienceKey:String}");
    params.audienceKey = filters.audienceKey;
  }
  if (filters.audienceDefinitionVersion != null) {
    conditions.push("audience_type_version = {audienceDefinitionVersion:UInt32}");
    params.audienceDefinitionVersion = filters.audienceDefinitionVersion;
  }
  if (filters.bindingId) {
    conditions.push("binding_id = {bindingId:String}");
    params.bindingId = filters.bindingId;
  }
  if (filters.bindingVersion != null) {
    conditions.push("binding_version = {bindingVersion:UInt32}");
    params.bindingVersion = filters.bindingVersion;
  }
  if (filters.decisionId) {
    conditions.push("decision_id = {decisionId:String}");
    params.decisionId = filters.decisionId;
  }
  if (filters.pageKey) {
    conditions.push("page_key = {pageKey:String}");
    params.pageKey = filters.pageKey;
  }
  if (filters.locale) {
    conditions.push("locale = {locale:String}");
    params.locale = filters.locale;
  }
  return { conditions, params };
}

function toRow(e: AnalyticsEventDTO) {
  return {
    event_id: e.eventId,
    org_id: e.orgId,
    event_type: e.eventType,
    event_source: e.eventSource,
    timestamp: toClickHouseTimestamp(e.timestamp),
    session_id: sessionIdForRow(e.sessionId),
    schema_id: uuidOrNull(e.schemaId),
    variant_id: stringOrNull(e.variantId),
    audience_key: e.audienceKey,
    audience_type_version: e.audienceDefinitionVersion,
    binding_id: e.bindingId,
    binding_version: e.bindingVersion,
    decision_id: e.decisionId,
    page_key: e.pageKey,
    locale: e.locale,
    meta: JSON.stringify(e.meta),
  };
}

function fromRow(row: Record<string, unknown>): AnalyticsEventDTO {
  return {
    eventId: String(row.event_id),
    orgId: String(row.org_id),
    eventType: String(row.event_type),
    eventSource: row.event_source as "server" | "frontend",
    timestamp: new Date(fromClickHouseTimestamp(String(row.timestamp))),
    sessionId: String(row.session_id),
    schemaId: row.schema_id ? String(row.schema_id) : null,
    variantId: row.variant_id ? String(row.variant_id) : null,
    audienceKey: row.audience_key ? String(row.audience_key) : null,
    audienceDefinitionVersion:
      row.audience_type_version == null ? null : Number(row.audience_type_version),
    bindingId: row.binding_id ? String(row.binding_id) : null,
    bindingVersion: row.binding_version == null ? null : Number(row.binding_version),
    decisionId: row.decision_id ? String(row.decision_id) : null,
    pageKey: row.page_key ? String(row.page_key) : null,
    locale: row.locale ? String(row.locale) : null,
    meta:
      typeof row.meta === "string"
        ? JSON.parse(String(row.meta))
        : (row.meta as Record<string, unknown>),
  };
}

async function countReplayChunkEvents(orgId: string, eventIds: string[]): Promise<number> {
  const response = await state.client!.query({
    query: `
      SELECT count() AS count
      FROM analytics_events
      WHERE org_id = {orgId:String}
        AND event_type = 'session_replay.chunk'
        AND event_id IN {eventIds:Array(UUID)}
    `,
    format: "JSONEachRow",
    query_params: { orgId, eventIds },
  });
  const rows = await response.json<{ count: string | number }>();
  const count = Number(rows[0]?.count ?? 0);
  if (!Number.isFinite(count) || count < 0) {
    throw new ServiceUnavailableError("ClickHouse returned an invalid replay chunk count");
  }
  return count;
}

export function createClickHouseAnalyticsStorage(): AnalyticsStorage {
  if (!state.client) state.client = getClickHouseClient();

  return {
    async ingest(event) {
      await state.client!.insert({
        table: "analytics_events",
        values: [toRow(event)],
        format: "JSONEachRow",
      });
    },

    async ingestBatch(events) {
      if (events.length === 0) return;
      await state.client!.insert({
        table: "analytics_events",
        values: events.map(toRow),
        format: "JSONEachRow",
      });
    },

    async query(filters) {
      const { conditions, params } = eventFilterConditions(filters);
      const ascending = filters.order === "asc";
      const direction = ascending ? "ASC" : "DESC";
      if (filters.cursor) {
        // Self-contained composite keyset over `(timestamp, event_id)`; the tuple comparison
        // matches the ORDER BY exactly and does not re-read the boundary row. An oldest-first
        // timeline uses the mirror comparison; the cursor fingerprint also carries the order.
        conditions.push(
          `(timestamp, toString(event_id)) ${ascending ? ">" : "<"} (toDateTime64({cursorTimestamp:String}, 3), {cursorEventId:String})`,
        );
        params.cursorTimestamp = toClickHouseTimestamp(filters.cursor.lastTimestamp);
        params.cursorEventId = filters.cursor.eventId;
      }

      const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const limit = filters.limit ?? 100;

      const rs = await state.client!.query({
        query: `SELECT * FROM analytics_events ${where} ORDER BY timestamp ${direction}, toString(event_id) ${direction} LIMIT ${limit}`,
        format: "JSONEachRow",
        query_params: params,
      });
      const rows = await rs.json<Record<string, unknown>>();
      return rows.map((r: Record<string, unknown>) => fromRow(r));
    },

    async aggregate(filters) {
      const groupCol = aggregateGroupColumn(filters.groupBy);
      const { conditions, params } = eventFilterConditions(filters);
      params.limit = filters.limit ?? 20;

      const rs = await state.client!.query({
        query: `
          SELECT
            ${groupCol} as key,
            count(*) as count
          FROM analytics_events
          WHERE ${conditions.join(" AND ")}
          GROUP BY ${groupCol}
          ORDER BY count DESC
          LIMIT {limit:UInt32}
        `,
        format: "JSONEachRow",
        query_params: params,
      });
      const rows = await rs.json<{ key: string | null; count: string }>();
      return rows.map((r: { key: string | null; count: string }) => ({
        key: coerceScalarString(r.key, "null"),
        count: Number(r.count),
      }));
    },

    async summarize(filters) {
      const { conditions, params } = eventFilterConditions(filters);
      const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const totals = await state.client!.query({
        query: `
          SELECT
            count() AS totalEvents,
            uniqExactIf(toString(session_id), session_id != {nilSessionId:String}) AS totalSessions,
            uniqExactIf(JSONExtractString(meta, 'userId'), JSONExtractString(meta, 'userId') != '') AS totalPeople
          FROM analytics_events
          ${where}
        `,
        format: "JSONEachRow",
        query_params: { ...params, nilSessionId: NIL_SESSION_ID },
      });
      const [totalRow] = await totals.json<{
        totalEvents: string;
        totalSessions: string;
        totalPeople: string;
      }>();

      // The smallest useful bucket for the selected window: hourly for a day or two, daily otherwise.
      // All-time (no bounds) is daily, which matches the table's 90-day TTL and stays bounded.
      const spanMs =
        filters.from && filters.to
          ? Math.max(0, filters.to.getTime() - filters.from.getTime())
          : Number.POSITIVE_INFINITY;
      const bucketFn = spanMs <= 2 * 86_400_000 ? "toStartOfHour" : "toStartOfDay";
      const series = await state.client!.query({
        query: `
          SELECT
            formatDateTime(${bucketFn}(timestamp), '%Y-%m-%dT%H:%i:%s.000Z', 'UTC') AS start,
            count() AS count
          FROM analytics_events
          ${where}
          GROUP BY start
          ORDER BY start
        `,
        format: "JSONEachRow",
        query_params: params,
      });
      const bucketRows = await series.json<{ start: string; count: string }>();

      return {
        totalEvents: Number(totalRow?.totalEvents ?? 0),
        totalSessions: Number(totalRow?.totalSessions ?? 0),
        totalPeople: Number(totalRow?.totalPeople ?? 0),
        buckets: bucketRows.map((row) => ({ start: String(row.start), count: Number(row.count) })),
      };
    },

    async listAnalyticsSessions(options) {
      const conditions = [`org_id = {orgId:String}`, `session_id != {nilSessionId:String}`];
      const params: Record<string, unknown> = {
        orgId: options.orgId,
        nilSessionId: NIL_SESSION_ID,
      };
      if (options.from) {
        conditions.push(`timestamp >= {from:DateTime64(3)}`);
        params.from = toClickHouseTimestamp(options.from);
      }
      if (options.to) {
        conditions.push(`timestamp <= {to:DateTime64(3)}`);
        params.to = toClickHouseTimestamp(options.to);
      }
      if (options.sessionId) {
        conditions.push(`session_id = {sessionId:String}`);
        params.sessionId = options.sessionId;
      }
      if (options.userId) {
        // A person's sessions are the sessions where any event carries the verified actor — the same
        // membership rule replay uses, without trusting a browser-supplied email or id.
        conditions.push(
          `session_id IN (SELECT session_id FROM analytics_events WHERE org_id = {orgId:String} AND session_id != {nilSessionId:String} AND JSONExtractString(meta, 'userId') = {userId:String})`,
        );
        params.userId = options.userId;
      }

      let cursorClause = "";
      if (options.cursor) {
        cursorClause = `AND (lastTimestamp < toDateTime64({cursorAt:String}, 3) OR (lastTimestamp = toDateTime64({cursorAt:String}, 3) AND sessionId < {cursorSessionId:String}))`;
        params.cursorAt = toClickHouseTimestamp(options.cursor.lastTimestamp);
        params.cursorSessionId = options.cursor.sessionId;
      }
      params.limit = options.limit;

      const rs = await state.client!.query({
        query: `
          SELECT * FROM (
            SELECT
              toString(session_id) AS sessionId,
              minIf(timestamp, event_type != '${REPLAY_CHUNK_EVENT_TYPE}') AS firstTimestamp,
              maxIf(timestamp, event_type != '${REPLAY_CHUNK_EVENT_TYPE}') AS lastTimestamp,
              countIf(event_type != '${REPLAY_CHUNK_EVENT_TYPE}') AS eventCount
            FROM analytics_events
            WHERE ${conditions.join(" AND ")}
            GROUP BY session_id
          )
          WHERE eventCount > 0 ${cursorClause}
          ORDER BY lastTimestamp DESC, sessionId DESC
          LIMIT {limit:UInt32}
        `,
        format: "JSONEachRow",
        query_params: params,
      });
      const rows = await rs.json<{
        sessionId: string;
        firstTimestamp: string;
        lastTimestamp: string;
        eventCount: string;
      }>();
      if (rows.length === 0) return [];

      // Recording availability is a property of the session, not of the event date window:
      // a chunk just outside the selected window still makes the journey playable. Ask for
      // chunk rows across the session's whole stored lifetime, scoped only by org and the
      // session ids on this page.
      const chunkResult = await state.client!.query({
        query: `
          SELECT
            toString(session_id) AS sessionId,
            count() AS chunkCount
          FROM analytics_events
          WHERE org_id = {orgId:String}
            AND event_type = '${REPLAY_CHUNK_EVENT_TYPE}'
            AND session_id IN {sessionIds:Array(String)}
          GROUP BY session_id
        `,
        format: "JSONEachRow",
        query_params: {
          orgId: options.orgId,
          sessionIds: rows.map((row) => String(row.sessionId)),
        },
      });
      const chunkRows = await chunkResult.json<{ sessionId: string; chunkCount: string }>();
      const recorded = new Set(
        chunkRows.filter((row) => Number(row.chunkCount) > 0).map((row) => String(row.sessionId)),
      );
      return rows.map<AnalyticsSessionSummary>((row) => ({
        sessionId: String(row.sessionId),
        firstTimestamp: fromClickHouseTimestamp(String(row.firstTimestamp)),
        lastTimestamp: fromClickHouseTimestamp(String(row.lastTimestamp)),
        eventCount: Number(row.eventCount),
        hasRecording: recorded.has(String(row.sessionId)),
      }));
    },

    async listAnalyticsPeople(filters) {
      const conditions = [
        "org_id = {orgId:String}",
        "event_type != 'session_replay.chunk'",
        "session_id != {nilSessionId:String}",
        "JSONExtractString(meta, 'userId') != ''",
      ];
      const params: Record<string, unknown> = {
        orgId: filters.orgId,
        nilSessionId: NIL_SESSION_ID,
      };
      if (filters.from) {
        conditions.push("timestamp >= {from:DateTime64(3)}");
        params.from = toClickHouseTimestamp(filters.from);
      }
      if (filters.to) {
        conditions.push("timestamp <= {to:DateTime64(3)}");
        params.to = toClickHouseTimestamp(filters.to);
      }
      if (filters.userId) {
        conditions.push("JSONExtractString(meta, 'userId') = {userId:String}");
        params.userId = filters.userId;
      }
      params.limit = filters.limit ?? 20;
      const rs = await state.client!.query({
        query: `
          SELECT
            JSONExtractString(meta, 'userId') AS userId,
            min(timestamp) AS firstSeen,
            max(timestamp) AS lastSeen,
            uniqExact(session_id) AS sessionCount,
            count() AS eventCount
          FROM analytics_events
          WHERE ${conditions.join(" AND ")}
          GROUP BY userId
          ORDER BY lastSeen DESC, userId ASC
          LIMIT {limit:UInt32}
        `,
        format: "JSONEachRow",
        query_params: params,
      });
      const rows = await rs.json<{
        userId: string;
        firstSeen: string;
        lastSeen: string;
        sessionCount: string;
        eventCount: string;
      }>();
      return rows.map<AnalyticsPersonSummary>((row) => ({
        userId: String(row.userId),
        firstSeen: fromClickHouseTimestamp(String(row.firstSeen)),
        lastSeen: fromClickHouseTimestamp(String(row.lastSeen)),
        sessionCount: Number(row.sessionCount),
        eventCount: Number(row.eventCount),
      }));
    },

    async listErrorIssues(
      filters: ErrorIssueFilters,
      page: { limit: number; position: { lastSeen: string; issueId: string } | null },
    ) {
      const conditions = [
        "org_id = {orgId:String}",
        "event_type = 'frontend.error'",
        "JSONExtractString(meta, 'issueFingerprint') != ''",
      ];
      const params: Record<string, unknown> = {
        orgId: filters.orgId,
        nilSessionId: NIL_SESSION_ID,
      };
      if (filters.from) {
        conditions.push("timestamp >= {from:DateTime64(3)}");
        params.from = toClickHouseTimestamp(filters.from);
      }
      if (filters.to) {
        conditions.push("timestamp <= {to:DateTime64(3)}");
        params.to = toClickHouseTimestamp(filters.to);
      }
      if (filters.type) {
        conditions.push("JSONExtractString(meta, 'type') = {errorType:String}");
        params.errorType = filters.type;
      }
      if (filters.route) {
        conditions.push("JSONExtractString(meta, 'errorRoute') = {route:String}");
        params.route = filters.route;
      }
      if (filters.issueFingerprint) {
        conditions.push("JSONExtractString(meta, 'issueFingerprint') = {issueId:String}");
        params.issueId = filters.issueFingerprint;
      }

      const having: string[] = [];
      if (filters.q) {
        having.push(
          `(positionCaseInsensitive(argMax(JSONExtractString(meta, 'message'), timestamp), {q:String}) > 0
            OR positionCaseInsensitive(argMax(JSONExtractString(meta, 'errorRoute'), timestamp), {q:String}) > 0
            OR positionCaseInsensitive(argMax(JSONExtractString(meta, 'type'), timestamp), {q:String}) > 0)`,
        );
        params.q = filters.q;
      }
      if (page.position) {
        having.push(
          `(max(timestamp) < toDateTime64({cursorAt:String}, 3)
            OR (max(timestamp) = toDateTime64({cursorAt:String}, 3)
              AND JSONExtractString(meta, 'issueFingerprint') > {cursorIssueId:String}))`,
        );
        params.cursorAt = toClickHouseTimestamp(new Date(page.position.lastSeen));
        params.cursorIssueId = page.position.issueId;
      }
      params.limit = page.limit;
      const havingClause = having.length > 0 ? `HAVING ${having.join(" AND ")}` : "";

      const rs = await state.client!.query({
        query: `
          SELECT
            JSONExtractString(meta, 'issueFingerprint') AS issueId,
            argMax(JSONExtractString(meta, 'type'), timestamp) AS issueType,
            argMax(JSONExtractString(meta, 'message'), timestamp) AS message,
            argMax(JSONExtractString(meta, 'errorRoute'), timestamp) AS route,
            min(timestamp) AS firstSeen,
            max(timestamp) AS lastSeen,
            count() AS reportCount,
            uniqExactIf(toString(session_id), session_id != {nilSessionId:String}) AS sessionCount
          FROM analytics_events
          WHERE ${conditions.join(" AND ")}
          GROUP BY issueId
          ${havingClause}
          ORDER BY lastSeen DESC, issueId ASC
          LIMIT {limit:UInt32}
        `,
        format: "JSONEachRow",
        query_params: params,
      });
      const rows = await rs.json<{
        issueId: string;
        issueType: string | null;
        message: string | null;
        route: string | null;
        firstSeen: string;
        lastSeen: string;
        reportCount: string | number;
        sessionCount: string | number;
      }>();
      return rows.map<ErrorIssue>((row) => ({
        issueId: String(row.issueId),
        type: String(row.issueType || "error"),
        title: errorIssueTitle({
          message: row.message ?? "",
          errorRoute: row.route ?? "",
        }),
        route: row.route ? String(row.route) : null,
        firstSeen: fromClickHouseTimestamp(String(row.firstSeen)),
        lastSeen: fromClickHouseTimestamp(String(row.lastSeen)),
        reportCount: Number(row.reportCount),
        sessionCount: Number(row.sessionCount),
      }));
    },

    async conversionRates(filters) {
      const conditions = [`org_id = {orgId:String}`];
      if (filters.schemaId) conditions.push(`schema_id = {schemaId:String}`);
      if (filters.variantId) conditions.push(`variant_id = {variantId:String}`);
      if (filters.from) conditions.push(`timestamp >= {from:DateTime64(3)}`);
      if (filters.to) conditions.push(`timestamp <= {to:DateTime64(3)}`);

      const rs = await state.client!.query({
        query: `
          SELECT
            variant_id as variantId,
            countIf(event_type = 'impression') as impressions,
            countIf(event_type = 'conversion') as conversions,
            if(
              countIf(event_type = 'impression') > 0,
              countIf(event_type = 'conversion') / countIf(event_type = 'impression'),
              0
            ) as rate
          FROM analytics_events
          WHERE ${conditions.join(" AND ")}
          GROUP BY variantId
          ORDER BY rate DESC
        `,
        format: "JSONEachRow",
        query_params: {
          orgId: filters.orgId,
          schemaId: filters.schemaId,
          variantId: filters.variantId,
          from: filters.from?.toISOString().replace("T", " ").replace("Z", ""),
          to: filters.to?.toISOString().replace("T", " ").replace("Z", ""),
        },
      });
      const rows = await rs.json<{
        variantId: string | null;
        impressions: string;
        conversions: string;
        rate: string;
      }>();
      return rows.map(
        (r: {
          variantId: string | null;
          impressions: string;
          conversions: string;
          rate: string;
        }) => ({
          variantId: r.variantId || null,
          impressions: Number(r.impressions),
          conversions: Number(r.conversions),
          rate: Number(r.rate),
        }),
      );
    },

    async segmentEvents(filters: SegmentEventsInput): Promise<SegmentEventsResult> {
      const conditions = [`org_id = {orgId:String}`];
      if (filters.from) conditions.push(`timestamp >= {from:DateTime64(3)}`);
      if (filters.to) conditions.push(`timestamp <= {to:DateTime64(3)}`);

      const totalRs = await state.client!.query({
        query: `SELECT count(*) as total FROM analytics_events WHERE ${conditions.join(" AND ")}`,
        format: "JSONEachRow",
        query_params: {
          orgId: filters.orgId,
          from: filters.from?.toISOString().replace("T", " ").replace("Z", ""),
          to: filters.to?.toISOString().replace("T", " ").replace("Z", ""),
        },
      });
      const totalRows = await totalRs.json<{ total: string }>();
      const totalEvents = Number(totalRows[0]?.total ?? "0");

      const clusterRs = await state.client!.query({
        query: `
          SELECT
            event_type as eventType,
            schema_id as schemaId,
            variant_id as variantId,
            audience_key as audienceKey,
            audience_type_version as audienceDefinitionVersion,
            binding_id as bindingId,
            binding_version as bindingVersion,
            decision_id as decisionId,
            page_key as pageKey,
            locale,
            count(*) as count
          FROM analytics_events
          WHERE ${conditions.join(" AND ")}
          GROUP BY event_type, schema_id, variant_id, audience_key,
            audience_type_version, binding_id, binding_version, decision_id, page_key, locale
          ORDER BY count DESC
          LIMIT {limit:UInt32}
        `,
        format: "JSONEachRow",
        query_params: {
          orgId: filters.orgId,
          from: filters.from?.toISOString().replace("T", " ").replace("Z", ""),
          to: filters.to?.toISOString().replace("T", " ").replace("Z", ""),
          limit: filters.limit ?? 50,
        },
      });
      const clusterRows = await clusterRs.json<{
        eventType: string;
        schemaId: string | null;
        variantId: string | null;
        audienceKey: string | null;
        audienceDefinitionVersion: string | number | null;
        bindingId: string | null;
        bindingVersion: string | number | null;
        decisionId: string | null;
        pageKey: string | null;
        locale: string | null;
        count: string;
      }>();

      const clusters = clusterRows.map((r) => ({
        eventType: r.eventType,
        schemaId: r.schemaId ?? null,
        variantId: r.variantId ?? null,
        audienceKey: r.audienceKey ?? null,
        audienceDefinitionVersion:
          r.audienceDefinitionVersion == null ? null : Number(r.audienceDefinitionVersion),
        bindingId: r.bindingId ?? null,
        bindingVersion: r.bindingVersion == null ? null : Number(r.bindingVersion),
        decisionId: r.decisionId ?? null,
        pageKey: r.pageKey ?? null,
        locale: r.locale ?? null,
        count: Number(r.count),
        avgMeta: {} as Record<string, number>,
      }));

      return { clusters, totalEvents };
    },

    /**
     * The list's page selection: sessions ordered by **last activity**, not chunk rows.
     *
     * The previous shape applied `LIMIT` to chunk rows (`ORDER BY timestamp DESC`), so one busy session's chunks could fill the
     * whole page and every other visitor disappeared from the table. Selecting sessions first — then reading those sessions'
     * rows — makes the page count people, and the row ceiling only bounds how heavy one page can be.
     */
    async listReplaySessionRefs(orgId, options) {
      const conditions = [
        `org_id = {orgId:String}`,
        `event_type = 'session_replay.chunk'`,
        `session_id != {nilSessionId:String}`,
      ];
      if (options.from) conditions.push(`timestamp >= {from:DateTime64(3)}`);
      if (options.to) conditions.push(`timestamp <= {to:DateTime64(3)}`);
      const queryParams: Record<string, string | number> = {
        orgId,
        nilSessionId: NIL_SESSION_ID,
        limit: options.limit,
      };
      if (options.from) {
        queryParams.from = toClickHouseTimestamp(options.from);
      }
      if (options.to) {
        queryParams.to = toClickHouseTimestamp(options.to);
      }

      if (options.userFilter) {
        const user = userMatchConditions(options.userFilter);
        if (!user.sql) return [];
        conditions.push(
          `session_id IN (SELECT session_id FROM analytics_events WHERE org_id = {orgId:String} AND session_id != {nilSessionId:String} AND (${user.sql}))`,
        );
        Object.assign(queryParams, user.params);
      }

      let having = "";
      if (options.cursor) {
        having = `HAVING max(timestamp) < toDateTime64({cursorAt:String}, 3)
          OR (max(timestamp) = toDateTime64({cursorAt:String}, 3) AND toString(session_id) < {cursorSessionId:String})`;
        queryParams.cursorAt = toClickHouseTimestamp(options.cursor.lastTimestamp);
        queryParams.cursorSessionId = options.cursor.sessionId;
      }

      const rs = await state.client!.query({
        query: `
          SELECT toString(session_id) AS sessionId, max(timestamp) AS lastTimestamp
          FROM analytics_events
          WHERE ${conditions.join(" AND ")}
          GROUP BY session_id
          ${having}
          ORDER BY max(timestamp) DESC, sessionId DESC
          LIMIT {limit:UInt32}
        `,
        format: "JSONEachRow",
        query_params: queryParams,
      });
      const rows = await rs.json<{ sessionId: string; lastTimestamp: string }>();
      return rows.map((row) => ({
        sessionId: String(row.sessionId),
        lastTimestamp: fromClickHouseTimestamp(String(row.lastTimestamp)),
      }));
    },

    async loadReplaySessionIdentities(orgId, sessionIds) {
      if (sessionIds.length === 0) return {};

      const rs = await state.client!.query({
        query: `
          SELECT
            session_id AS sessionId,
            nullIf(anyIf(JSONExtractString(meta, 'userId'), JSONExtractString(meta, 'userId') != ''), '') AS userId,
            max(event_type = 'user_identified') AS identifiedMidSession
          FROM analytics_events
          WHERE org_id = {orgId:String}
            AND session_id IN {sessionIds:Array(String)}
          GROUP BY session_id
        `,
        format: "JSONEachRow",
        query_params: { orgId, sessionIds },
      });
      const rows = await rs.json<{
        sessionId: string;
        userId: string | null;
        identifiedMidSession: number | boolean;
      }>();

      const out: Record<string, ReplaySessionIdentity> = {};
      for (const row of rows) {
        out[String(row.sessionId)] = {
          userId: row.userId ?? null,
          identifiedMidSession: Boolean(row.identifiedMidSession),
        };
      }
      return out;
    },

    /**
     * The retention sweep's read. `bytes` is `null` when the row predates size recording — the sweep resolves those sizes from
     * the blob store instead of guessing, because a guessed size evicts the wrong sessions.
     *
     * **Bound, stated rather than hidden:** the scan is oldest-first (expiry is what must never be missed) and capped at
     * {@link REPLAY_ROW_SCAN_LIMIT}. Above that bound the *newest* rows are invisible to this pass, so the reported usage and
     * the cap check under-count until the expired rows are gone; with a 30-day window the oldest rows are exactly the ones the
     * next pass removes, so repeated runs converge. A tenant at that volume wants the aggregate query, not this scan.
     */
    async listReplayChunkRows(orgId) {
      const rs = await state.client!.query({
        query: `
          SELECT
            toString(event_id) AS eventId,
            toString(session_id) AS sessionId,
            timestamp AS timestamp,
            nullIf(JSONExtractString(meta, 'storageKey'), '') AS storageKey,
            nullIf(JSONExtractString(meta, 'bytes'), '') AS bytes
          FROM analytics_events
          WHERE org_id = {orgId:String}
            AND event_type = 'session_replay.chunk'
          ORDER BY timestamp ASC
          LIMIT {limit:UInt32}
        `,
        format: "JSONEachRow",
        query_params: { orgId, limit: REPLAY_ROW_SCAN_LIMIT },
      });
      const rows = await rs.json<{
        eventId: string;
        sessionId: string;
        timestamp: string;
        storageKey: string | null;
        bytes: string | number | null;
      }>();
      return rows.map((row) => {
        const bytes =
          row.bytes === null || row.bytes === undefined ? Number.NaN : Number(row.bytes);
        return {
          eventId: String(row.eventId),
          sessionId: String(row.sessionId),
          timestamp: new Date(String(row.timestamp)),
          storageKey: row.storageKey ?? null,
          bytes: Number.isFinite(bytes) && bytes >= 0 ? bytes : null,
        };
      });
    },

    /**
     * Delete replay chunk rows by event id.
     *
     * The predicate names the event type as well as the ids: retention must never be able to delete an ordinary analytics event
     * even if an id were somehow duplicated across types. `mutations_sync = 2` waits for completion, so a sweep that reports
     * "removed" has actually removed.
     *
     * The returned count is measured, not assumed: rows matching the predicate before the mutation minus those still matching
     * after it. An `ALTER … DELETE` response's `written_rows` is not a deleted-row count on every ClickHouse version (some
     * report 0 after a real delete); the old fallback then reported the requested batch size, which inflated the retention
     * audit whenever an id was already gone.
     */
    async deleteReplayChunkEvents(orgId, eventIds) {
      if (eventIds.length === 0) return 0;
      let removed = 0;
      // Batched: one `IN (...)` with 200k ids exceeds the request-size limits of the proxies in front of the API (and the
      // ClickHouse client's own URL length), so the mutation is issued in bounded slices.
      for (let start = 0; start < eventIds.length; start += REPLAY_DELETE_BATCH) {
        const batch = eventIds.slice(start, start + REPLAY_DELETE_BATCH);
        const before = await countReplayChunkEvents(orgId, batch);
        if (before === 0) continue;
        await state.client!.command({
          query: `
            ALTER TABLE analytics_events
            DELETE WHERE org_id = {orgId:String}
              AND event_type = 'session_replay.chunk'
              AND event_id IN {eventIds:Array(UUID)}
          `,
          query_params: { orgId, eventIds: batch },
          clickhouse_settings: { mutations_sync: "2" },
        });
        const after = await countReplayChunkEvents(orgId, batch);
        removed += Math.max(0, before - after);
      }
      return removed;
    },

    async listReplayOrgIds() {
      const rs = await state.client!.query({
        query: `
          SELECT DISTINCT org_id AS orgId
          FROM analytics_events
          WHERE event_type = 'session_replay.chunk'
          LIMIT {limit:UInt32}
        `,
        format: "JSONEachRow",
        query_params: { limit: REPLAY_ROW_SCAN_LIMIT },
      });
      const rows = await rs.json<{ orgId: string }>();
      return rows.map((row) => String(row.orgId));
    },
  };
}
