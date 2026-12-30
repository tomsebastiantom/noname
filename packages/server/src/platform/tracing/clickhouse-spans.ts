import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import type { ObservabilitySpan, SpanStore } from "./observability-spans";

/**
 * ClickHouse writer for `observability_spans`.
 *
 * This client is deliberately **untraced**: the analytics/ClickHouse tracing wrapper creates a
 * ClickHouse span per query, and storing that span would create another query span forever. The
 * span store must stay outside the trace pipeline it observes.
 *
 * Loaded only through the lazy default store (`getDefaultSpanStore`), never at tracing preload; a
 * live ClickHouse is not needed to test the processor or the writer (the client is injectable).
 */
function clickHouseCredentials(): { username: string; password: string } {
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
  return { username: username || "noname", password: password || "noname_dev" };
}

function createClickHouseClient(): ClickHouseClient {
  const { username, password } = clickHouseCredentials();
  return createClient({
    url: process.env.CLICKHOUSE_URL || "http://localhost:8123",
    username,
    password,
    database: process.env.CLICKHOUSE_DB || "app",
    request_timeout: 10_000,
  });
}

let sharedClient: ClickHouseClient | null = null;

function ensureClient(): ClickHouseClient {
  if (!sharedClient) sharedClient = createClickHouseClient();
  return sharedClient;
}

function toClickHouseTimestamp(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").replace("Z", "");
}

/** The exact row shape inserted into `observability_spans` (snake_case matches migration 0006). */
export function observabilitySpanRow(span: ObservabilitySpan): Record<string, unknown> {
  return {
    org_id: span.orgId,
    trace_id: span.traceId,
    span_id: span.spanId,
    parent_span_id: span.parentSpanId,
    service: span.service,
    kind: span.kind,
    name: span.name,
    started_at: toClickHouseTimestamp(span.startTimeMs),
    duration_ms: span.durationMs,
    status: span.status,
    outcome: span.outcome,
    route: span.route,
    session_id: span.sessionId,
    user_id: span.userId,
    request_id: span.requestId,
    release: span.release,
    environment: span.environment,
    attributes_json: JSON.stringify(span.attributes),
    ingested_at: toClickHouseTimestamp(span.ingestedAtMs),
    expires_at: toClickHouseTimestamp(span.expiresAtMs),
  };
}

export interface ClickHouseSpanStoreOptions {
  /** Test/deployment injection: any object with ClickHouse's `insert` is enough. */
  client?: Pick<ClickHouseClient, "insert"> & Partial<Pick<ClickHouseClient, "close">>;
}

export function createClickHouseSpanStore(options: ClickHouseSpanStoreOptions = {}): SpanStore {
  const injected = options.client;
  const target = (): { insert: ClickHouseClient["insert"] } => injected ?? ensureClient();
  return {
    async write(spans) {
      if (spans.length === 0) return;
      // ReplacingMergeTree(ingested_at) keyed by (org, trace, started_at, span_id) makes a
      // redelivered insert idempotent; retries of the same trace do not duplicate rows.
      await target().insert({
        table: "observability_spans",
        values: spans.map(observabilitySpanRow),
        format: "JSONEachRow",
      });
    },
    async close() {
      if (injected) {
        await injected.close?.();
        return;
      }
      if (sharedClient) {
        const current = sharedClient;
        sharedClient = null;
        await current.close();
      }
    },
  };
}
