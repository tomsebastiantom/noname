import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchErrorIssue, fetchErrorIssues } from "./errors";

const ISSUE_ID = "a".repeat(64);
const ISSUE = {
  issueId: ISSUE_ID,
  type: "unhandled",
  title: "Payment failed",
  route: "/checkout",
  firstSeen: "2026-12-01T10:00:00.000Z",
  lastSeen: "2026-12-01T11:00:00.000Z",
  reportCount: 3,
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
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/analytics/errors?");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("limit=25");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("cursor=cursor-1");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("q=pay");
  });

  it("fails with the field path when an issue drifts", async () => {
    respondWith({ data: { items: [{ ...ISSUE, reportCount: "three" }], nextCursor: null } });

    await expect(fetchErrorIssues({})).rejects.toThrow(/reportCount/);
  });

  it("parses an issue detail with its occurrences", async () => {
    const detail = {
      issue: ISSUE,
      occurrences: [
        {
          eventId: "evt-1",
          timestamp: "2026-12-01T11:00:00.000Z",
          sessionId: "sess-1",
          traceId: "trace-1",
          spanId: "span-1",
          type: "unhandled",
          message: "Payment failed",
          stack: "Error: failed",
          url: "https://shop.example/checkout",
          userAgent: "Chrome",
          route: "/checkout",
          count: 2,
        },
      ],
    };
    respondWith({ data: detail });

    await expect(fetchErrorIssue(ISSUE_ID, {})).resolves.toEqual(detail);
  });
});
