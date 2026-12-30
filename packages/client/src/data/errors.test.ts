import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchErrorIssue, fetchErrorIssues, updateErrorIssueStatus } from "./errors";

const ISSUE_ID = "a".repeat(64);
const ISSUE = {
  issueId: ISSUE_ID,
  type: "unhandled",
  title: "Payment failed",
  route: "/checkout",
  status: "open",
  snoozedUntil: null,
  service: "web",
  firstSeen: "2026-12-01T10:00:00.000Z",
  lastSeen: "2026-12-01T11:00:00.000Z",
  firstRelease: "r1",
  lastRelease: "r2",
  occurrenceCount: 3,
  sessionCount: 2,
};

function respondWith(body: unknown) {
  const fetchMock = vi.fn(
    async (..._args: unknown[]) => new Response(JSON.stringify(body), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("error issue queries", () => {
  it("sends the page and filters and parses the returned issues", async () => {
    const fetchMock = respondWith({ data: { items: [ISSUE], nextCursor: "next-page" } });

    await expect(
      fetchErrorIssues(
        { from: "2026-12-01T00:00:00.000Z", to: "2026-12-02T00:00:00.000Z", q: "pay" },
        { cursor: "cursor-1", limit: 25 },
      ),
    ).resolves.toEqual({ items: [ISSUE], nextCursor: "next-page" });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/observability/errors?");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("limit=25");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("cursor=cursor-1");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("q=pay");
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain("/api/analytics/errors");
  });

  it("fails with the field path when an issue drifts", async () => {
    respondWith({
      data: { items: [{ ...ISSUE, occurrenceCount: "three" }], nextCursor: null },
    });

    await expect(fetchErrorIssues({})).rejects.toThrow(/occurrenceCount/);
  });

  it("parses an issue detail with its occurrences, including server-redacted correlation", async () => {
    const occurrence = {
      occurrenceId: "evt-1",
      issueId: ISSUE_ID,
      timestamp: "2026-12-01T11:00:00.000Z",
      sessionId: "sess-1",
      userId: "",
      traceId: "trace-1",
      spanId: "span-1",
      requestId: null,
      service: "web",
      source: "browser",
      type: "unhandled",
      httpStatus: null,
      message: "Payment failed",
      stack: "Error: failed",
      url: "https://shop.example/checkout",
      userAgent: "Chrome",
      breadcrumbs: [],
      tags: {},
      route: "/checkout",
      release: "r2",
      environment: "test",
      count: 2,
    };
    const detail = {
      issue: ISSUE,
      occurrences: [
        occurrence,
        {
          ...occurrence,
          occurrenceId: "evt-2",
          sessionId: null,
          traceId: null,
          spanId: null,
          requestId: null,
        },
      ],
    };
    respondWith({ data: detail });

    const parsed = await fetchErrorIssue(ISSUE_ID, {});
    expect(parsed).toEqual(detail);
    expect(parsed.occurrences[1]).toMatchObject({
      sessionId: null,
      traceId: null,
      spanId: null,
      requestId: null,
      message: "Payment failed",
      stack: "Error: failed",
    });
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toContain(
      `/api/observability/errors/${ISSUE_ID}`,
    );
  });

  it("PATCHes a status transition and parses the updated issue", async () => {
    const updated = { ...ISSUE, status: "resolved", snoozedUntil: null };
    const fetchMock = respondWith({ data: updated });
    await expect(
      updateErrorIssueStatus(
        ISSUE_ID,
        { status: "resolved" },
        { from: "2026-12-01T00:00:00.000Z", to: "2026-12-02T00:00:00.000Z" },
      ),
    ).resolves.toEqual(updated);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toContain(`/api/observability/errors/${ISSUE_ID}?from=`);
    expect(String(url)).toContain("to=2026-12-02T00");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ status: "resolved" });
  });
});
