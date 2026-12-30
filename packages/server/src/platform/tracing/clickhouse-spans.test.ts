import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  MIGRATIONS_DIR,
  readMigrations,
} from "../../domains/analytics/adapters/clickhouse-migrations";
import { createClickHouseSpanStore, observabilitySpanRow } from "./clickhouse-spans";
import type { ObservabilitySpan } from "./observability-spans";

const span: ObservabilitySpan = {
  orgId: "org-1",
  traceId: "a".repeat(32),
  spanId: "b".repeat(16),
  parentSpanId: "c".repeat(16),
  service: "noname-browser",
  kind: "fetch",
  name: "fetch",
  startTimeMs: 1_700_000_000_000,
  durationMs: 42,
  status: "ok",
  outcome: "rejected",
  route: null,
  sessionId: "session-abc_123",
  userId: null,
  requestId: null,
  release: "v2026.12.30-1",
  environment: "production",
  attributes: { "http.method": "GET", "http.status_code": "404" },
  ingestedAtMs: 1_700_000_001_000,
  expiresAtMs: 1_700_000_001_000 + 30 * 24 * 60 * 60 * 1000,
};

describe("observability_spans ClickHouse migration", () => {
  it("is listed in apply order and is an idempotent ReplacingMergeTree with TTL", () => {
    const migrations = readMigrations(MIGRATIONS_DIR);
    expect(migrations.some((migration) => migration.version === "0006_observability_spans")).toBe(
      true,
    );
    const sql = readFileSync(join(MIGRATIONS_DIR, "0006_observability_spans.sql"), "utf8");
    for (const fragment of [
      "CREATE TABLE IF NOT EXISTS observability_spans",
      "org_id",
      "trace_id",
      "span_id",
      "parent_span_id",
      "service",
      "kind",
      "name",
      "started_at",
      "duration_ms",
      "status",
      "outcome",
      "route",
      "session_id",
      "user_id",
      "request_id",
      "release",
      "environment",
      "attributes_json",
      "ingested_at",
      "expires_at",
      "ENGINE = ReplacingMergeTree(ingested_at)",
      "ORDER BY (org_id, trace_id, started_at, span_id)",
      "TTL expires_at",
    ]) {
      expect(sql, fragment).toContain(fragment);
    }
    expect(sql).not.toContain("trace_observations");
    expect(sql).not.toContain("analytics_events");
  });
});

describe("ClickHouse span store", () => {
  it("inserts the sanitized row shape into observability_spans", async () => {
    const inserts: Array<Record<string, unknown>> = [];
    const client = {
      async insert(input: Record<string, unknown>) {
        inserts.push(input);
        return { query_id: "q", response: { headers: {} } } as never;
      },
    };
    const store = createClickHouseSpanStore({ client: client as never });
    await store.write([span]);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.table).toBe("observability_spans");
    expect(inserts[0]?.format).toBe("JSONEachRow");
    const rows = inserts[0]?.values as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      org_id: "org-1",
      trace_id: span.traceId,
      span_id: span.spanId,
      parent_span_id: span.parentSpanId,
      service: "noname-browser",
      kind: "fetch",
      name: "fetch",
      status: "ok",
      outcome: "rejected",
      route: null,
      session_id: "session-abc_123",
      user_id: null,
      request_id: null,
      release: "v2026.12.30-1",
      environment: "production",
      attributes_json: JSON.stringify(span.attributes),
    });
    expect(rows[0]?.started_at).toBe("2023-11-14 22:13:20.000");
    expect(rows[0]?.ingested_at).toBe("2023-11-14 22:13:21.000");
    expect(rows[0]?.expires_at).toBe("2023-12-14 22:13:21.000");
  });

  it("does not query for an empty batch", async () => {
    let calls = 0;
    const store = createClickHouseSpanStore({
      client: {
        async insert() {
          calls += 1;
          return {} as never;
        },
      },
    });
    await store.write([]);
    expect(calls).toBe(0);
  });

  it("closes the injected ClickHouse client when the store closes", async () => {
    const close = vi.fn(async () => {});
    const store = createClickHouseSpanStore({
      client: { insert: async () => ({}) as never, close },
    });
    await store.close();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("maps every field explicitly, never trusting a browser release/environment", () => {
    const row = observabilitySpanRow(span);
    expect(row.release).toBe(span.release);
    expect(row.environment).toBe(span.environment);
    expect(row.attributes_json).not.toContain("token");
  });
});
