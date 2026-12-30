import fs from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const clickhouseClient = vi.hoisted(() => ({
  command: vi.fn(async () => ({})),
  insert: vi.fn(async (_config?: unknown) => ({})),
  query: vi.fn(),
}));

vi.mock("@clickhouse/client", () => ({
  createClient: vi.fn(() => clickhouseClient),
}));

import { createClickHouseErrorOccurrenceStore } from "./clickhouse-occurrences";
import type { ErrorOccurrenceRecord } from "../ports";

const SESSION = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const OCCURRENCE = "11111111-2222-4333-8444-555555555555";
const ISSUE_ID = "a".repeat(64);

function occurrence(overrides: Partial<ErrorOccurrenceRecord> = {}): ErrorOccurrenceRecord {
  return {
    occurrenceId: OCCURRENCE,
    issueId: ISSUE_ID,
    orgId: "org-1",
    userId: "user-1",
    sessionId: SESSION,
    traceId: "trace-1",
    spanId: "span-1",
    requestId: "req-1",
    timestamp: new Date("2026-12-01T11:00:00.000Z"),
    service: "web",
    source: "browser",
    route: "/checkout",
    type: "unhandled",
    httpStatus: null,
    message: "Payment failed",
    stack: "Error: failed",
    breadcrumbs: [{ message: "clicked" }],
    tags: { component: "checkout" },
    url: "https://shop.example/checkout",
    userAgent: "Chrome",
    count: 4,
    release: "r2",
    environment: "test",
    ...overrides,
  };
}

beforeEach(() => {
  clickhouseClient.insert.mockClear();
  clickhouseClient.query.mockReset();
});

describe("error_occurrences ClickHouse store", () => {
  it("declares an idempotent migration keyed by org/issue/occurrence with a TTL", () => {
    const sql = fs.readFileSync(
      "packages/server/clickhouse/migrations/0005_error_occurrences.sql",
      "utf8",
    );
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS error_occurrences");
    expect(sql).toContain("ENGINE = ReplacingMergeTree(ingested_at)");
    expect(sql).toContain("ORDER BY (org_id, issue_id, occurrence_id)");
    expect(sql).toContain("TTL toDateTime(timestamp) + INTERVAL 90 DAY");
    expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|ALTER TABLE/);
  });

  it("inserts once per org/issue/occurrence and treats a browser retry as idempotent", async () => {
    const store = createClickHouseErrorOccurrenceStore();
    clickhouseClient.query.mockResolvedValueOnce({
      json: vi.fn(async () => [{ count: "0" }]),
    });
    await expect(store.insert(occurrence())).resolves.toBe(true);

    const existence = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    expect(existence.query).toContain("FROM error_occurrences FINAL");
    expect(existence.query_params).toEqual({
      orgId: "org-1",
      issueId: ISSUE_ID,
      occurrenceId: OCCURRENCE,
    });
    expect(clickhouseClient.insert).toHaveBeenCalledTimes(1);
    const insert = clickhouseClient.insert.mock.calls[0]?.[0] as {
      table: string;
      values: Array<Record<string, unknown>>;
    };
    expect(insert.table).toBe("error_occurrences");
    expect(insert.values[0]).toMatchObject({
      occurrence_id: OCCURRENCE,
      issue_id: ISSUE_ID,
      org_id: "org-1",
      user_id: "user-1",
      session_id: SESSION,
      source: "browser",
      service: "web",
      release: "r2",
      environment: "test",
      count: 4,
    });
    expect(JSON.parse(String(insert.values[0]?.tags))).toEqual({ component: "checkout" });

    clickhouseClient.query.mockResolvedValueOnce({
      json: vi.fn(async () => [{ count: "1" }]),
    });
    await expect(store.insert(occurrence({ orgId: "org-1" }))).resolves.toBe(false);
    expect(clickhouseClient.insert).toHaveBeenCalledTimes(1);
  });

  it("keeps occurrence/session counts scoped by org and returned issue ids", async () => {
    const store = createClickHouseErrorOccurrenceStore();
    clickhouseClient.query.mockResolvedValueOnce({
      json: vi.fn(async () => [{ issueId: ISSUE_ID, occurrenceCount: "7", sessionCount: "3" }]),
    });
    const counts = await store.countsForIssues("org-1", [ISSUE_ID], {
      from: new Date("2026-12-01T00:00:00.000Z"),
      to: new Date("2026-12-02T00:00:00.000Z"),
    });
    expect(counts).toEqual({
      [ISSUE_ID]: { occurrenceCount: 7, sessionCount: 3 },
    });
    const call = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    expect(call.query).toContain("FROM error_occurrences FINAL");
    expect(call.query).toContain("org_id = {orgId:String}");
    expect(call.query).toContain("issue_id IN {issueIds:Array(String)}");
    expect(call.query).toContain("uniqExactIf(toString(session_id)");
    expect(call.query).toContain("timestamp >= {from:DateTime64(3)}");
    expect(call.query).toContain("timestamp <= {to:DateTime64(3)}");
    expect(call.query).not.toMatch(/sum\s*\(/i);
    expect(call.query_params).toMatchObject({
      orgId: "org-1",
      issueIds: [ISSUE_ID],
      nilSessionId: "00000000-0000-0000-0000-000000000000",
      from: "2026-12-01 00:00:00.000",
      to: "2026-12-02 00:00:00.000",
    });
  });

  it("reads occurrence detail by org/issue with a timestamp keyset and no OFFSET", async () => {
    const store = createClickHouseErrorOccurrenceStore();
    clickhouseClient.query.mockResolvedValueOnce({
      json: vi.fn(async () => [
        {
          occurrence_id: OCCURRENCE,
          issue_id: ISSUE_ID,
          org_id: "org-1",
          user_id: "user-1",
          session_id: SESSION,
          trace_id: "trace-1",
          span_id: "span-1",
          request_id: "req-1",
          timestamp: "2026-12-01 11:00:00.000",
          service: "web",
          source: "browser",
          route: "/checkout",
          type: "unhandled",
          http_status: null,
          message: "Payment failed",
          stack: "Error: failed",
          breadcrumbs: JSON.stringify([{ message: "clicked" }]),
          tags: JSON.stringify({ component: "checkout" }),
          url: "https://shop.example/checkout",
          user_agent: "Chrome",
          count: 4,
          release: "r2",
          environment: "test",
        },
      ]),
    });
    const rows = await store.listForIssue("org-1", ISSUE_ID, { limit: 10 });
    expect(rows[0]).toMatchObject({
      occurrenceId: OCCURRENCE,
      issueId: ISSUE_ID,
      orgId: "org-1",
      sessionId: SESSION,
      source: "browser",
      release: "r2",
      environment: "test",
      count: 4,
      tags: { component: "checkout" },
      breadcrumbs: [{ message: "clicked" }],
    });
    expect(rows[0]?.timestamp.toISOString()).toBe("2026-12-01T11:00:00.000Z");
    const call = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    expect(call.query).toContain("FROM error_occurrences FINAL");
    expect(call.query).toContain("org_id = {orgId:String}");
    expect(call.query).toContain("issue_id = {issueId:String}");
    expect(call.query).toContain("ORDER BY timestamp DESC, toString(occurrence_id) DESC");
    expect(call.query).toContain("LIMIT {limit:UInt32}");
    expect(call.query).not.toContain("OFFSET");
    expect(call.query_params).toMatchObject({ orgId: "org-1", issueId: ISSUE_ID, limit: 10 });
  });
});
