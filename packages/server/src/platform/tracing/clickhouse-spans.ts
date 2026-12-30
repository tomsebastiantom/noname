import type { ClickHouseClient } from "@clickhouse/client";
import type { ObservabilitySpan, SpanStore } from "./observability-spans";

/**
 * ClickHouse writer for `observability_spans`.
 *
 * This client is deliberately **untraced**: the analytics/ClickHouse tracing wrapper creates a
 * ClickHouse span per query, and storing that span would create another query span forever. The
 * span store must stay outside the trace pipeline it observes.
 *
 * The client is injected by the composition layer that owns ClickHouse credentials; this module
 * stays free of env, kernel errors and process-global state.
 */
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
  /** Any object with ClickHouse's `insert` is enough; owned by the caller that created it. */
  client: Pick<ClickHouseClient, "insert"> & Partial<Pick<ClickHouseClient, "close">>;
}

export function createClickHouseSpanStore(options: ClickHouseSpanStoreOptions): SpanStore {
  const client = options.client;
  return {
    async write(spans) {
      if (spans.length === 0) return;
      // ReplacingMergeTree(ingested_at) keyed by (org, trace, started_at, span_id) makes a
      // redelivered insert idempotent; retries of the same trace do not duplicate rows.
      await client.insert({
        table: "observability_spans",
        values: spans.map(observabilitySpanRow),
        format: "JSONEachRow",
      });
    },
    async close() {
      await client.close?.();
    },
  };
}
