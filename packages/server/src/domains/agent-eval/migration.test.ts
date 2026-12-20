import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readMigrations } from "../analytics/adapters/clickhouse-migrations";
import { toClickHouseResultRow } from "./results";
import type { AgentEvalCaseResult } from "./types";

const sql = readFileSync(
  new URL("../../../clickhouse/migrations/0004_agent_eval_results.sql", import.meta.url),
  "utf8",
);

function sampleResult(): AgentEvalCaseResult {
  return {
    schemaVersion: 1,
    suiteId: "first-slice",
    suiteVersion: "1.0.0",
    runId: "11111111-1111-4111-8111-111111111111",
    caseId: "site-builder.golden",
    agentType: "site_builder",
    mode: "fixture",
    orgId: "org-eval-first-slice",
    startedAt: new Date("2026-12-19T12:00:00.000Z"),
    endedAt: new Date("2026-12-19T12:00:01.500Z"),
    durationMs: 1500,
    passed: true,
    outcome: "passed",
    assertionResults: [{ assertion: "tool_selection", passed: true, detail: "ok" }],
    toolCalls: [{ tool: "readDocument", status: "ok", choice: "correct", durationMs: 4 }],
    offeredTools: ["readDocument"],
    drafts: [],
    toolSelectionAccuracy: 1,
    invalidToolCalls: 0,
    unauthorizedAttempts: [],
    approvalLabel: "not_required",
    approvalCounts: { approved: 0, rejected: 0, missing: 0 },
    approvalLabels: [],
    blockedTools: [],
    tokens: { input: 10, output: 5, total: 15 },
    costMicros: null,
    costUnknown: true,
    retries: 0,
    stopReason: "completed",
    promptHash: "a".repeat(64),
    error: null,
    metadata: { execution: "recorded", tenantId: "first-slice" },
    retentionDays: 180,
  };
}

function sqlColumns(): string[] {
  return sql.split("\n").flatMap((line) => {
    const match = /^ {2}([a-z_][a-z0-9_]*)\s+/.exec(line);
    return match?.[1] ? [match[1]] : [];
  });
}

describe("0004 agent_eval_results migration", () => {
  it("creates a dedicated append-only table, never analytics_events", () => {
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS agent_eval_results");
    expect(sql).not.toMatch(
      /(?:CREATE TABLE(?: IF NOT EXISTS)?|ALTER TABLE|DROP TABLE)\s+analytics_events/i,
    );
    expect(sql).not.toMatch(/\b(?:DROP|TRUNCATE|ALTER)\b/i);
    expect(sql).toContain("ENGINE = MergeTree");
  });

  it("declares every row field the writer produces and nothing without a writer or default", () => {
    const written = new Set(Object.keys(toClickHouseResultRow(sampleResult())));
    const columns = new Set(sqlColumns());
    expect([...written].filter((key) => !columns.has(key))).toEqual([]);
    const serverDefaults = new Set(["ingested_at"]);
    expect(
      [...columns].filter((column) => !written.has(column) && !serverDefaults.has(column)),
    ).toEqual([]);
  });

  it("orders by org/suite/case/time and expires rows by their own retention", () => {
    expect(sql).toContain("PARTITION BY toYYYYMM(started_at)");
    expect(sql).toContain(
      "ORDER BY (org_id, suite_id, suite_version, case_id, started_at, run_id)",
    );
    expect(sql).toContain("TTL expires_at");
    expect(sql).toContain("INDEX run_id_idx run_id TYPE bloom_filter(0.01) GRANULARITY 4");
    expect(sql).toContain("started_at                DateTime64(3, 'UTC')");
    expect(sql).toContain("tool_selection_accuracy   Float32");
    expect(sql).toContain("cost_micros               Nullable(UInt64)");
    expect(sql).toContain("offered_tools             Array(String)");
    expect(sql).toContain("approval_label            LowCardinality(String)");
  });

  it("is picked up by the deploy migration loader in lexical order", () => {
    const migrations = readMigrations();
    const versions = migrations.map((migration) => migration.version);
    expect(versions).toContain("0004_agent_eval_results");
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions).toEqual([...versions].sort());
    expect(versions.indexOf("0004_agent_eval_results")).toBeGreaterThan(
      versions.indexOf("0003_trace_observations"),
    );
  });
});
