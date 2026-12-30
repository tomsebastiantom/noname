import { describe, expect, it, vi } from "vitest";
import { createCursorCodec } from "../../kernel/http/pagination";
import { noteSwallowed } from "../../platform/swallowed";
import type {
  ErrorIssueRow,
  ErrorIssueStore,
  ErrorOccurrenceAccess,
  ErrorOccurrenceRecord,
  ErrorOccurrenceStore,
} from "./ports";
import { createObservabilityErrorService } from "./service";

vi.mock("../../platform/swallowed", () => ({
  noteSwallowed: vi.fn(),
  countSwallowed: vi.fn(),
}));

const NOW = new Date("2026-12-01T12:00:00.000Z");
const ISSUE_ID = "a".repeat(64);
const SESSION = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const UUID = "11111111-2222-4333-8444-555555555555";
const ALL_ACCESS: ErrorOccurrenceAccess = { replay: true, traces: true };

const codec = createCursorCodec({
  keys: [{ version: "1", secret: "k".repeat(64) }],
});

function issueRow(overrides: Partial<ErrorIssueRow> = {}): ErrorIssueRow {
  return {
    orgId: "org-1",
    issueId: ISSUE_ID,
    status: "open",
    snoozedUntil: null,
    firstSeen: new Date("2026-12-01T10:00:00.000Z"),
    lastSeen: new Date("2026-12-01T11:00:00.000Z"),
    firstRelease: "r1",
    lastRelease: "r2",
    title: "Payment failed",
    type: "unhandled",
    route: "/checkout",
    service: "web",
    ...overrides,
  };
}

function occurrenceRecord(overrides: Partial<ErrorOccurrenceRecord> = {}): ErrorOccurrenceRecord {
  return {
    occurrenceId: UUID,
    issueId: ISSUE_ID,
    orgId: "org-1",
    userId: "user-1",
    sessionId: SESSION,
    traceId: "trace-1",
    spanId: "span-1",
    requestId: "",
    timestamp: new Date("2026-12-01T11:00:00.000Z"),
    service: "web",
    source: "browser",
    route: "/checkout",
    type: "unhandled",
    httpStatus: null,
    message: "Payment failed count=7",
    stack: "Error: failed",
    breadcrumbs: [],
    tags: {},
    url: "https://shop.example/checkout",
    userAgent: "Chrome",
    count: 7,
    release: "r2",
    environment: "test",
    ...overrides,
  };
}

function harness(
  overrides: {
    insertResult?: boolean;
    rows?: ErrorIssueRow[];
    getRow?: ErrorIssueRow | null;
    updateRow?: ErrorIssueRow | null;
    occurrence?: Partial<ErrorOccurrenceRecord>;
  } = {},
) {
  const occurrences: ErrorOccurrenceStore = {
    insert: vi.fn(async () => overrides.insertResult ?? true),
    countsForIssues: vi.fn(async () => ({
      [ISSUE_ID]: { occurrenceCount: 7, sessionCount: 3 },
    })),
    listForIssue: vi.fn(async () => [occurrenceRecord(overrides.occurrence)]),
  };
  const issues: ErrorIssueStore = {
    upsertFromOccurrence: vi.fn(async () => undefined),
    ensureFromOccurrence: vi.fn(async () => undefined),
    list: vi.fn(async () => overrides.rows ?? [issueRow()]),
    get: vi.fn(async () => ("getRow" in overrides ? (overrides.getRow ?? null) : issueRow())),
    updateStatus: vi.fn(async () =>
      "updateRow" in overrides ? (overrides.updateRow ?? null) : issueRow(),
    ),
  };
  const service = createObservabilityErrorService({
    occurrences,
    issues,
    now: () => NOW,
    release: "r2",
    environment: "test",
    cursorCodec: codec,
  });
  return { service, occurrences, issues };
}

describe("observability error service", () => {
  it("inserts one sanitized occurrence first, then upserts its issue with server release/env", async () => {
    const { service, occurrences, issues } = harness();
    const result = await service.record({
      source: "browser",
      orgId: "org-1",
      userId: "user-1",
      sessionId: SESSION,
      occurrenceId: UUID,
      service: "web",
      url: "https://shop.example/checkout?token=secret",
      type: "unhandled",
      message: "Failed token=abc123 jane@example.com",
      stack: "Error: failed token=stack-secret",
      tags: { token: "tag-secret" },
      breadcrumbs: [{ message: "click token=crumb-secret" }],
      count: 12,
    });

    expect(result.issueId).toMatch(/^[a-f0-9]{64}$/);
    expect(result.service).toBe("web");
    expect(result.release).toBe("r2");
    expect(result.environment).toBe("test");
    expect(result.url).toBe("https://shop.example/checkout");
    expect(result.message).not.toContain("abc123");
    expect(result.message).not.toContain("jane@example.com");
    expect(JSON.stringify(result.tags)).not.toContain("tag-secret");
    expect(JSON.stringify(result.breadcrumbs)).not.toContain("crumb-secret");
    expect(result.count).toBe(12);
    expect(occurrences.insert).toHaveBeenCalledTimes(1);
    expect(issues.upsertFromOccurrence).toHaveBeenCalledTimes(1);
    expect(vi.mocked(occurrences.insert).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(issues.upsertFromOccurrence).mock.invocationCallOrder[0]!,
    );
    expect(vi.mocked(issues.upsertFromOccurrence).mock.calls[0]?.[1]).toEqual(NOW);
  });

  it("does not reopen an issue for a duplicate retry of an existing occurrence", async () => {
    const { service, occurrences, issues } = harness({ insertResult: false });
    await service.record({
      source: "browser",
      orgId: "org-1",
      occurrenceId: UUID,
      service: "web",
      url: "/checkout",
      message: "Failed",
    });
    expect(occurrences.insert).toHaveBeenCalledTimes(1);
    expect(issues.upsertFromOccurrence).not.toHaveBeenCalled();
    expect(issues.ensureFromOccurrence).toHaveBeenCalledTimes(1);
  });

  it("recovers a missing issue row on retry after the first occurrence insert succeeded but upsert failed", async () => {
    let issueRow: ErrorIssueRow | null = null;
    const occurrences = {
      insert: vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
      countsForIssues: vi.fn(async () => ({})),
      listForIssue: vi.fn(async () => []),
    } satisfies ErrorOccurrenceStore;
    const issues = {
      upsertFromOccurrence: vi.fn(async () => {
        throw new Error("postgres unavailable");
      }),
      ensureFromOccurrence: vi.fn(async (row: ErrorOccurrenceRecord, _now: Date) => {
        issueRow ??= {
          orgId: row.orgId,
          issueId: row.issueId,
          status: "open",
          snoozedUntil: null,
          firstSeen: row.timestamp,
          lastSeen: row.timestamp,
          firstRelease: row.release,
          lastRelease: row.release,
          title: "Payment failed",
          type: row.type,
          route: row.route,
          service: row.service,
        };
      }),
      list: vi.fn(async () => []),
      get: vi.fn(async () => null),
      updateStatus: vi.fn(async () => null),
    } satisfies ErrorIssueStore;
    const service = createObservabilityErrorService({
      occurrences,
      issues,
      now: () => NOW,
      release: "r2",
      environment: "test",
      cursorCodec: codec,
    });
    const input = {
      source: "browser" as const,
      orgId: "org-1",
      service: "web",
      url: "/checkout",
      message: "Payment failed",
    };

    await expect(service.record(input)).rejects.toThrow("postgres unavailable");
    expect(issueRow).toBeNull();
    await expect(service.record(input)).resolves.toBeTruthy();
    expect(issueRow).not.toBeNull();
    expect(issues.ensureFromOccurrence).toHaveBeenCalledTimes(1);
    expect(issues.upsertFromOccurrence).toHaveBeenCalledTimes(1);
    expect(occurrences.insert).toHaveBeenCalledTimes(2);
  });

  it("uses occurrence count from ClickHouse for issue rows, never the summed count attribute", async () => {
    const rows = [issueRow(), issueRow({ issueId: "b".repeat(64), lastSeen: NOW })];
    const { service, occurrences, issues } = harness({ rows });
    const page = await service.listIssues({ orgId: "org-1" }, { limit: 1, position: null });

    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeTruthy();
    expect(page.items[0]).toMatchObject({
      occurrenceCount: 7,
      sessionCount: 3,
      status: "open",
      firstRelease: "r1",
      lastRelease: "r2",
    });
    expect(occurrencesCaptured(occurrences)).toEqual([
      {
        orgId: "org-1",
        ids: [ISSUE_ID, "b".repeat(64)],
        window: { from: undefined, to: undefined },
      },
    ]);
    expect(issues.list).toHaveBeenCalledWith({ orgId: "org-1" }, { limit: 2, position: null }, NOW);
  });

  it("returns the issue state with its latest occurrences and null for a missing issue", async () => {
    const { service, occurrences, issues } = harness();
    const detail = await service.getIssue(
      "org-1",
      ISSUE_ID,
      {
        from: new Date("2026-12-01T00:00:00.000Z"),
        to: NOW,
        limit: 10,
      },
      ALL_ACCESS,
    );
    expect(detail?.issue).toMatchObject({ issueId: ISSUE_ID, occurrenceCount: 7 });
    expect(detail?.occurrences[0]).toMatchObject({
      occurrenceId: UUID,
      issueId: ISSUE_ID,
      source: "browser",
      release: "r2",
      environment: "test",
      count: 7,
    });
    expect(issues.get).toHaveBeenCalledWith("org-1", ISSUE_ID, NOW);
    expect(occurrences.listForIssue).toHaveBeenCalledWith("org-1", ISSUE_ID, {
      from: new Date("2026-12-01T00:00:00.000Z"),
      to: NOW,
      limit: 10,
    });

    const missing = harness({ getRow: null });
    await expect(
      missing.service.getIssue("org-1", ISSUE_ID, { limit: 10 }, ALL_ACCESS),
    ).resolves.toBeNull();
    expect(missing.occurrences.listForIssue).not.toHaveBeenCalled();
  });

  it("gates occurrence correlation ids while keeping the sanitized message and stack", async () => {
    const { service } = harness({
      occurrence: {
        traceId: "trace-1",
        spanId: "span-1",
        requestId: "req-1",
      },
    });
    const options = { limit: 10 };

    const analyst = await service.getIssue("org-1", ISSUE_ID, options, {
      replay: false,
      traces: false,
    });
    expect(analyst?.occurrences[0]).toMatchObject({
      sessionId: null,
      traceId: null,
      spanId: null,
      requestId: null,
      message: "Payment failed count=7",
      stack: "Error: failed",
    });

    const replay = await service.getIssue("org-1", ISSUE_ID, options, {
      replay: true,
      traces: false,
    });
    expect(replay?.occurrences[0]).toMatchObject({
      sessionId: SESSION,
      traceId: null,
      spanId: null,
      requestId: null,
    });

    const traces = await service.getIssue("org-1", ISSUE_ID, options, {
      replay: false,
      traces: true,
    });
    expect(traces?.occurrences[0]).toMatchObject({
      sessionId: null,
      traceId: "trace-1",
      spanId: "span-1",
      requestId: "req-1",
    });

    const admin = await service.getIssue("org-1", ISSUE_ID, options, ALL_ACCESS);
    expect(admin?.occurrences[0]).toMatchObject({
      sessionId: SESSION,
      traceId: "trace-1",
      spanId: "span-1",
      requestId: "req-1",
    });
  });

  it("updates status with a future snooze and refuses a past snooze", async () => {
    const { service, issues, occurrences } = harness({
      updateRow: issueRow({
        status: "snoozed",
        snoozedUntil: new Date("2026-12-02T12:00:00.000Z"),
      }),
    });
    const until = "2026-12-02T12:00:00.000Z";
    const window = {
      from: new Date("2026-12-01T00:00:00.000Z"),
      to: new Date("2026-12-02T00:00:00.000Z"),
    };
    const issue = await service.updateStatus(
      "org-1",
      ISSUE_ID,
      { status: "snoozed", snoozedUntil: until },
      window,
    );
    expect(issue).toMatchObject({ status: "snoozed", snoozedUntil: until });
    expect(issues.updateStatus).toHaveBeenCalledWith(
      "org-1",
      ISSUE_ID,
      { status: "snoozed", snoozedUntil: new Date(until) },
      NOW,
    );
    expect(occurrences.countsForIssues).toHaveBeenCalledWith("org-1", [ISSUE_ID], window);

    const invalid = harness();
    await expect(
      invalid.service.updateStatus("org-1", ISSUE_ID, {
        status: "snoozed",
        snoozedUntil: "2026-12-01T11:59:00.000Z",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(invalid.issues.updateStatus).not.toHaveBeenCalled();

    const missing = harness({ updateRow: null });
    await expect(
      missing.service.updateStatus("org-1", ISSUE_ID, { status: "resolved" }),
    ).resolves.toBeNull();
  });

  it("counts and logs a fire-and-forget store failure without throwing", async () => {
    const { service, occurrences } = harness();
    vi.mocked(occurrences.insert).mockRejectedValueOnce(new Error("clickhouse down"));
    expect(() =>
      service.recordInBackground({
        source: "server",
        orgId: "org-1",
        service: "api",
        route: "GET /fail",
        message: "boom",
      }),
    ).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(noteSwallowed).toHaveBeenCalledWith("observability.error-boundary", expect.any(Error));
  });
});

function occurrencesCaptured(store: ErrorOccurrenceStore) {
  return vi.mocked(store.countsForIssues).mock.calls.map(([orgId, ids, window]) => ({
    orgId,
    ids,
    window,
  }));
}
