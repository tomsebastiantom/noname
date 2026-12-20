import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readMigrations } from "../analytics/adapters/clickhouse-migrations";
import { toClickHouseTraceRow } from "./adapters/clickhouse";
import { createTraceContext } from "./context";
import { createTraceStore } from "./store";
import type { TraceObservation } from "./types";

const sql = readFileSync(
  new URL("../../../clickhouse/migrations/0003_trace_observations.sql", import.meta.url),
  "utf8",
);

const REQUIRED_COLUMNS = [
  "schema_version",
  "org_id",
  "trace_id",
  "span_id",
  "parent_span_id",
  "run_id",
  "root_run_id",
  "parent_run_id",
  "kind",
  "name",
  "status",
  "agent_type",
  "registered_agent_id",
  "started_at",
  "ended_at",
  "duration_ms",
  "provider",
  "model",
  "prompt_hash",
  "prompt_version",
  "tokens_input",
  "tokens_output",
  "tokens_total",
  "tokens_cache_read",
  "tokens_cache_write",
  "tokens_reasoning",
  "tokens_unknown",
  "usage_cost_micros",
  "usage_cost_unknown",
  "usage_raw",
  "finish_reason",
  "stop_reason",
  "tool_name",
  "tool_version",
  "tool_call_id",
  "args_json",
  "args_ref",
  "args_sha256",
  "args_bytes",
  "result_json",
  "result_ref",
  "result_sha256",
  "result_bytes",
  "error_type",
  "error_message",
  "capability_id",
  "grant_id",
  "approval_id",
  "approval_decision",
  "idempotency_key",
  "attempt",
  "max_attempts",
  "retry_of_span_id",
  "redaction_mode",
  "retention_policy",
  "retention_days",
  "expires_at",
  "metadata_json",
  "ingested_at",
];

const RUN = "11111111-1111-4111-8111-111111111111";

function sqlColumns(): string[] {
  return sql.split("\n").flatMap((line) => {
    const match = /^ {2}([a-z_][a-z0-9_]*)\s+/.exec(line);
    return match?.[1] ? [match[1]] : [];
  });
}

async function writtenRowKeys(): Promise<Set<string>> {
  const observations: TraceObservation[] = [];
  const store = createTraceStore({
    sink: {
      append: async (items) => {
        observations.push(...items);
      },
    },
    clock: () => new Date("2026-12-19T12:00:00.000Z"),
    flushIntervalMs: 0,
  });
  const context = createTraceContext({ runId: RUN, rootRunId: RUN });
  const handle = store.startSpan({
    orgId: "org-1",
    context,
    kind: "model_attempt",
    provider: "openai",
    model: "gpt-x",
  });
  await handle.end({ usage: { input: 1 }, args: { prompt: "hi" } });
  await store.flush();
  const observation = observations[0];
  if (!observation) throw new Error("sample observation was not written");
  return new Set(Object.keys(toClickHouseTraceRow(observation)));
}

describe("0003 trace observations migration", () => {
  it("creates a dedicated MergeTree table, never the 90-day analytics table", () => {
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS trace_observations");
    expect(sql).not.toMatch(
      /(?:CREATE TABLE(?: IF NOT EXISTS)?|ALTER TABLE|DROP TABLE)\s+analytics_events/i,
    );
    expect(sql).not.toMatch(/\b(?:DROP|TRUNCATE|ALTER)\b/i);
  });

  it("declares every observation field the write API produces", () => {
    for (const column of REQUIRED_COLUMNS) {
      expect(sql, `missing column ${column}`).toMatch(new RegExp(`^\\s*${column}\\s`, "m"));
    }
  });

  it("uses org + trace/run + time in the sort key and an expiry-based TTL", () => {
    expect(sql).toContain("ENGINE = ReplacingMergeTree(ingested_at)");
    expect(sql).toContain("PARTITION BY toYYYYMM(started_at)");
    expect(sql).toContain("ORDER BY (org_id, trace_id, run_id, started_at, span_id)");
    expect(sql).toContain("TTL expires_at");
    expect(sql).toContain("INDEX run_id_idx run_id TYPE bloom_filter(0.01) GRANULARITY 4");
    expect(sql).toContain("started_at           DateTime64(3, 'UTC')");
    expect(sql).toContain("tokens_unknown       Array(String)");
    expect(sql).toContain("approval_id          Nullable(UUID)");
  });

  it("declares every key the adapter writes and no column without a writer or a server default", async () => {
    const written = await writtenRowKeys();
    const columns = new Set(sqlColumns());
    expect([...written].filter((key) => !columns.has(key))).toEqual([]);
    const serverDefaults = new Set(["ingested_at"]);
    expect(
      [...columns].filter((column) => !written.has(column) && !serverDefaults.has(column)),
    ).toEqual([]);
  });

  it("is picked up by the deploy migration loader in lexical order", () => {
    const migrations = readMigrations();
    const versions = migrations.map((migration) => migration.version);
    expect(versions).toContain("0003_trace_observations");
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions).toEqual([...versions].sort());
    expect(versions.indexOf("0003_trace_observations")).toBeGreaterThan(
      versions.indexOf("0002_safe_upgrades"),
    );
  });
});
