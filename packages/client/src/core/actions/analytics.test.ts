import { beforeEach, describe, expect, it, vi } from "vitest";
import { analyticsEventsScopeKey, DEFAULT_ANALYTICS_VIEW } from "../../lib/analytics-view";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  fetchAnalyticsEvents: vi.fn(),
  fetchAnalyticsAggregations: vi.fn(),
  fetchAnalyticsSummary: vi.fn(),
  fetchAnalyticsSessions: vi.fn(),
  fetchRecentAnalyticsPeople: vi.fn(),
}));

vi.mock("../../data/analytics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../data/analytics")>();
  return {
    ...actual,
    fetchAnalyticsEvents: mocks.fetchAnalyticsEvents,
    fetchAnalyticsAggregations: mocks.fetchAnalyticsAggregations,
    fetchAnalyticsSummary: mocks.fetchAnalyticsSummary,
    fetchAnalyticsSessions: mocks.fetchAnalyticsSessions,
    fetchRecentAnalyticsPeople: mocks.fetchRecentAnalyticsPeople,
  };
});

import { analyticsActions, resetAnalyticsPagerForTests } from "./analytics";

const FROM = "2026-12-01T00:00:00.000Z";
const TO = "2026-12-08T00:00:00.000Z";
const SESSION_ID = "11111111-1111-4111-8111-111111111111";

const SUMMARY = {
  totalEvents: 2,
  totalSessions: 1,
  totalPeople: 1,
  buckets: [{ start: "2026-12-07T00:00:00.000Z", count: 2 }],
  comparison: null,
};

function event(eventId: string) {
  return { eventId };
}

function session(sessionId: string, eventCount = 1) {
  return {
    sessionId,
    firstTimestamp: "2026-12-07T10:00:00.000Z",
    lastTimestamp: "2026-12-07T10:05:00.000Z",
    eventCount,
    userId: "maria",
    identifiedMidSession: false,
    hasRecording: true,
  };
}

function person(userId = "maria") {
  return {
    userId,
    userEmail: "maria@example.com",
    userDisplayName: "Maria",
    firstSeen: "2026-12-01T00:00:00.000Z",
    lastSeen: "2026-12-07T10:05:00.000Z",
    sessionCount: 2,
    eventCount: 8,
  };
}

function collector() {
  const writes = new Map<string, unknown>();
  return {
    writes,
    setState: (path: string, value: unknown) => {
      writes.set(path, value);
    },
  };
}

beforeEach(() => {
  resetAnalyticsPagerForTests();
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.fetchAnalyticsSummary.mockResolvedValue(SUMMARY);
  mocks.fetchAnalyticsAggregations.mockResolvedValue([{ key: "page_view", count: 2 }]);
});

describe("analytics overview loading through one filtered scope", () => {
  it("loads the summary, breakdown and newest events with the same filters and pages the stream", async () => {
    mocks.fetchAnalyticsEvents
      .mockResolvedValueOnce({ items: [event("e1")], nextCursor: "cursor-2" })
      .mockResolvedValueOnce({ items: [event("e2")], nextCursor: null })
      .mockResolvedValueOnce({ items: [event("e1")], nextCursor: "cursor-2" });
    const { writes, setState } = collector();
    const params = {
      tab: "events" as const,
      from: FROM,
      to: TO,
      eventType: "forms.submitted",
      eventSource: "server" as const,
      pageSize: 25,
      includeInternal: false,
    };
    const filters = {
      from: FROM,
      to: TO,
      eventType: "forms.submitted",
      eventSource: "server" as const,
      includeInternal: false,
      limit: 25,
    };

    await analyticsActions.loadAnalyticsAdmin(params, setState);

    expect(mocks.fetchAnalyticsSummary).toHaveBeenCalledWith({
      from: FROM,
      to: TO,
      eventType: "forms.submitted",
      eventSource: "server",
      includeInternal: false,
    });
    expect(mocks.fetchAnalyticsAggregations).toHaveBeenCalledWith("eventType", 10, filters);
    expect(mocks.fetchAnalyticsEvents).toHaveBeenCalledWith(filters, { signal: expect.anything() });
    expect(writes.get(ADMIN_STATE.analytics.summary)).toEqual(SUMMARY);
    expect(writes.get(ADMIN_STATE.analytics.aggregations)).toEqual([
      { key: "page_view", count: 2 },
    ]);
    expect(writes.get(ADMIN_STATE.analytics.events)).toEqual([event("e1")]);
    expect(writes.get(ADMIN_STATE.analytics.eventsPageIndex)).toBe(0);
    expect(writes.get(ADMIN_STATE.analytics.loading)).toBe(false);

    await analyticsActions.nextAnalyticsEventsPage({}, setState);
    expect(mocks.fetchAnalyticsEvents).toHaveBeenLastCalledWith(
      { ...filters, cursor: "cursor-2" },
      { signal: expect.anything() },
    );
    expect(writes.get(ADMIN_STATE.analytics.events)).toEqual([event("e2")]);
    expect(writes.get(ADMIN_STATE.analytics.eventsPageIndex)).toBe(1);
    expect(writes.get(ADMIN_STATE.analytics.nextCursor)).toBeNull();

    // On the final page Next is a no-op; Previous replays the saved first-page (null) cursor.
    await analyticsActions.nextAnalyticsEventsPage({}, setState);
    expect(mocks.fetchAnalyticsEvents).toHaveBeenCalledTimes(2);
    await analyticsActions.previousAnalyticsEventsPage({}, setState);
    expect(mocks.fetchAnalyticsEvents).toHaveBeenLastCalledWith(filters, {
      signal: expect.anything(),
    });
    expect(writes.get(ADMIN_STATE.analytics.eventsPageIndex)).toBe(0);
  });

  it("keeps the current events and shows the error when Next fails", async () => {
    mocks.fetchAnalyticsEvents
      .mockResolvedValueOnce({ items: [event("e1")], nextCursor: "cursor-2" })
      .mockRejectedValueOnce(new Error("network down"));
    const { writes, setState } = collector();

    await analyticsActions.loadAnalyticsAdmin({ tab: "events" }, setState);
    await analyticsActions.nextAnalyticsEventsPage({}, setState);

    expect(writes.get(ADMIN_STATE.analytics.events)).toEqual([event("e1")]);
    expect(writes.get(ADMIN_STATE.analytics.error)).toBe("network down");
  });

  it("keeps the current page and history when a refresh fails", async () => {
    mocks.fetchAnalyticsEvents
      .mockResolvedValueOnce({ items: [event("e1")], nextCursor: "cursor-2" })
      .mockResolvedValueOnce({ items: [event("e2")], nextCursor: "cursor-3" })
      .mockRejectedValueOnce(new Error("refresh down"));
    const { writes, setState } = collector();

    await analyticsActions.loadAnalyticsAdmin({ tab: "events" }, setState);
    await analyticsActions.nextAnalyticsEventsPage({}, setState);
    await analyticsActions.loadAnalyticsAdmin({ tab: "events" }, setState);

    expect(writes.get(ADMIN_STATE.analytics.events)).toEqual([event("e2")]);
    expect(writes.get(ADMIN_STATE.analytics.nextCursor)).toBe("cursor-3");
    expect(writes.get(ADMIN_STATE.analytics.eventsPageIndex)).toBe(1);
    expect(writes.get(ADMIN_STATE.analytics.error)).toBe("refresh down");
  });

  it("keeps the summary and top events while a same-scope refresh loads and after it fails, then clears for a new scope", async () => {
    const REFRESHED_SUMMARY = { ...SUMMARY, totalEvents: 5 };
    let settleSummary!: (value: typeof SUMMARY) => void;
    const pendingSummary = new Promise<typeof SUMMARY>((resolve) => {
      settleSummary = resolve;
    });
    let settleNextSummary!: (value: typeof SUMMARY) => void;
    const nextSummary = new Promise<typeof SUMMARY>((resolve) => {
      settleNextSummary = resolve;
    });
    mocks.fetchAnalyticsEvents.mockResolvedValue({ items: [event("e1")], nextCursor: null });
    mocks.fetchAnalyticsSummary
      .mockResolvedValueOnce(SUMMARY)
      .mockReturnValueOnce(pendingSummary)
      .mockReturnValueOnce(nextSummary);
    mocks.fetchAnalyticsAggregations
      .mockResolvedValueOnce([{ key: "page_view", count: 2 }])
      .mockRejectedValueOnce(new Error("aggregation down"))
      .mockResolvedValueOnce([{ key: "form_submitted", count: 3 }]);
    const { writes, setState } = collector();

    await analyticsActions.loadAnalyticsAdmin({ tab: "events" }, setState);
    expect(writes.get(ADMIN_STATE.analytics.summary)).toEqual(SUMMARY);
    const initialScope = analyticsEventsScopeKey({
      range: DEFAULT_ANALYTICS_VIEW.range,
      eventType: DEFAULT_ANALYTICS_VIEW.eventType,
      pageSize: DEFAULT_ANALYTICS_VIEW.pageSize,
      includeInternal: DEFAULT_ANALYTICS_VIEW.includeReplayChunks,
    });
    expect(writes.get(ADMIN_STATE.analytics.eventsScope)).toBe(initialScope);

    const refreshing = analyticsActions.loadAnalyticsAdmin({ tab: "events" }, setState);
    await Promise.resolve();
    expect(writes.get(ADMIN_STATE.analytics.summary)).toEqual(SUMMARY);
    expect(writes.get(ADMIN_STATE.analytics.aggregations)).toEqual([
      { key: "page_view", count: 2 },
    ]);
    expect(writes.get(ADMIN_STATE.analytics.loading)).toBe(true);

    settleSummary(REFRESHED_SUMMARY);
    await refreshing;
    expect(writes.get(ADMIN_STATE.analytics.summary)).toEqual(REFRESHED_SUMMARY);
    expect(writes.get(ADMIN_STATE.analytics.aggregations)).toEqual([
      { key: "page_view", count: 2 },
    ]);
    expect(writes.get(ADMIN_STATE.analytics.error)).toBe("aggregation down");
    expect(writes.get(ADMIN_STATE.analytics.eventsScope)).toBe(initialScope);

    const nextLoad = analyticsActions.loadAnalyticsAdmin(
      { tab: "events", eventType: "form_submitted" },
      setState,
    );
    await Promise.resolve();
    expect(writes.get(ADMIN_STATE.analytics.summary)).toBeNull();
    expect(writes.get(ADMIN_STATE.analytics.aggregations)).toEqual([]);
    settleNextSummary(REFRESHED_SUMMARY);
    await nextLoad;
    expect(writes.get(ADMIN_STATE.analytics.summary)).toEqual(REFRESHED_SUMMARY);
    expect(writes.get(ADMIN_STATE.analytics.aggregations)).toEqual([
      { key: "form_submitted", count: 3 },
    ]);
    expect(writes.get(ADMIN_STATE.analytics.eventsScope)).not.toBe(initialScope);
  });

  it("shows the fallback code when the summary fails without hiding the event stream", async () => {
    mocks.fetchAnalyticsSummary.mockRejectedValueOnce(new Error(""));
    mocks.fetchAnalyticsEvents.mockResolvedValueOnce({ items: [event("e1")], nextCursor: null });
    const { writes, setState } = collector();

    await analyticsActions.loadAnalyticsAdmin({ tab: "events" }, setState);

    expect(writes.get(ADMIN_STATE.analytics.summary)).toBeNull();
    expect(writes.get(ADMIN_STATE.analytics.events)).toEqual([event("e1")]);
    expect(writes.get(ADMIN_STATE.analytics.error)).toBe("analytics.loadFailed");
  });
});

describe("analytics people and journeys", () => {
  it("loads recent identified visitors when People has no search or session", async () => {
    mocks.fetchRecentAnalyticsPeople.mockResolvedValueOnce([person()]);
    const { writes, setState } = collector();

    await analyticsActions.loadAnalyticsAdmin({ tab: "people", from: FROM, to: TO }, setState);

    expect(mocks.fetchRecentAnalyticsPeople).toHaveBeenCalledWith({ from: FROM, to: TO });
    expect(mocks.fetchAnalyticsSessions).not.toHaveBeenCalled();
    expect(writes.get(ADMIN_STATE.analytics.recentPeople)).toEqual([person()]);
    expect(writes.get(ADMIN_STATE.analytics.recentPeopleLoading)).toBe(false);
    expect(writes.get(ADMIN_STATE.analytics.recentPeopleError)).toBeNull();
  });

  it("loads a person's sessions and the selected session's oldest-first timeline", async () => {
    mocks.fetchAnalyticsSessions.mockImplementation(async (query: Record<string, unknown>) => {
      if (query.sessionId === SESSION_ID) {
        return { items: [session(SESSION_ID)], nextCursor: null, person: person() };
      }
      return {
        items: [session(SESSION_ID), session("22222222-2222-4222-8222-222222222222")],
        nextCursor: "sessions-2",
        person: person(),
      };
    });
    mocks.fetchAnalyticsEvents.mockResolvedValueOnce({
      items: [event("timeline-1")],
      nextCursor: null,
    });
    const { writes, setState } = collector();

    await analyticsActions.loadAnalyticsAdmin(
      {
        tab: "people",
        query: "maria@example.com",
        session: SESSION_ID,
        from: FROM,
        to: TO,
      },
      setState,
    );

    expect(mocks.fetchAnalyticsSessions).toHaveBeenCalledWith(
      { user: "maria@example.com", from: FROM, to: TO },
      { signal: expect.anything() },
    );
    expect(mocks.fetchAnalyticsSessions).toHaveBeenCalledWith({ sessionId: SESSION_ID });
    expect(mocks.fetchAnalyticsEvents).toHaveBeenCalledWith(
      { sessionId: SESSION_ID, order: "asc", limit: 100, includeInternal: false },
      { signal: expect.anything() },
    );
    expect(writes.get(ADMIN_STATE.analytics.person)).toEqual(person());
    expect(writes.get(ADMIN_STATE.analytics.selectedSession)).toEqual(session(SESSION_ID));
    expect(writes.get(ADMIN_STATE.analytics.sessions)).toHaveLength(2);
    expect(writes.get(ADMIN_STATE.analytics.timelineEvents)).toEqual([event("timeline-1")]);
    expect(writes.get(ADMIN_STATE.analytics.sessionsPageIndex)).toBe(0);
    expect(writes.get(ADMIN_STATE.analytics.timelinePageIndex)).toBe(0);
    expect(writes.get(ADMIN_STATE.analytics.sessionsLoading)).toBe(false);
    expect(writes.get(ADMIN_STATE.analytics.timelineLoading)).toBe(false);
  });

  it("keeps a direct session search independent of the date window", async () => {
    mocks.fetchAnalyticsSessions.mockResolvedValue({
      items: [session(SESSION_ID)],
      nextCursor: null,
      person: person(),
    });
    mocks.fetchAnalyticsEvents.mockResolvedValueOnce({ items: [], nextCursor: null });
    const { writes, setState } = collector();

    await analyticsActions.loadAnalyticsAdmin(
      { tab: "people", session: SESSION_ID, from: FROM, to: TO },
      setState,
    );

    expect(mocks.fetchAnalyticsSessions).toHaveBeenCalledWith({ sessionId: SESSION_ID });
    expect(mocks.fetchAnalyticsSessions).toHaveBeenCalledWith(
      { sessionId: SESSION_ID },
      { signal: expect.anything() },
    );
    expect(mocks.fetchAnalyticsSessions).toHaveBeenCalledTimes(2);
    expect(mocks.fetchAnalyticsEvents).toHaveBeenCalledWith(
      { sessionId: SESSION_ID, order: "asc", limit: 100, includeInternal: false },
      { signal: expect.anything() },
    );
    expect(writes.get(ADMIN_STATE.analytics.person)).toEqual(person());
    expect(writes.get(ADMIN_STATE.analytics.selectedSession)).toEqual(session(SESSION_ID));
  });

  it("keeps the selected session's recording status when the sessions page is empty", async () => {
    mocks.fetchAnalyticsSessions.mockImplementation(async (query: Record<string, unknown>) => {
      if (query.sessionId === SESSION_ID) {
        return { items: [session(SESSION_ID)], nextCursor: null, person: person() };
      }
      return { items: [], nextCursor: null, person: person() };
    });
    mocks.fetchAnalyticsEvents.mockResolvedValueOnce({ items: [], nextCursor: null });
    const { writes, setState } = collector();

    await analyticsActions.loadAnalyticsAdmin(
      { tab: "people", query: "maria", session: SESSION_ID, from: FROM, to: TO },
      setState,
    );

    expect(writes.get(ADMIN_STATE.analytics.sessions)).toEqual([]);
    expect(writes.get(ADMIN_STATE.analytics.selectedSession)).toEqual(session(SESSION_ID));
    expect(writes.get(ADMIN_STATE.analytics.selectedSessionError)).toBeNull();
  });

  it("keeps the page-level person when the session page has no rows", async () => {
    mocks.fetchAnalyticsSessions.mockResolvedValueOnce({
      items: [],
      nextCursor: null,
      person: person(),
    });
    const { writes, setState } = collector();

    await analyticsActions.loadAnalyticsAdmin(
      { tab: "people", query: "maria", from: FROM, to: TO },
      setState,
    );

    expect(writes.get(ADMIN_STATE.analytics.sessions)).toEqual([]);
    expect(writes.get(ADMIN_STATE.analytics.person)).toEqual(person());
  });

  it("pages a person's sessions with the same search query and keeps the person", async () => {
    mocks.fetchAnalyticsSessions
      .mockResolvedValueOnce({
        items: [session(SESSION_ID)],
        nextCursor: "sessions-2",
        person: person(),
      })
      .mockResolvedValueOnce({
        items: [session("22222222-2222-4222-8222-222222222222")],
        nextCursor: null,
        person: person(),
      })
      .mockResolvedValueOnce({
        items: [session(SESSION_ID)],
        nextCursor: "sessions-2",
        person: person(),
      });
    const { writes, setState } = collector();

    await analyticsActions.loadAnalyticsAdmin(
      { tab: "people", query: "maria", from: FROM, to: TO },
      setState,
    );
    await analyticsActions.nextAnalyticsSessionsPage({}, setState);

    expect(mocks.fetchAnalyticsSessions).toHaveBeenLastCalledWith(
      { user: "maria", from: FROM, to: TO, cursor: "sessions-2" },
      { signal: expect.anything() },
    );
    expect(writes.get(ADMIN_STATE.analytics.sessions)).toEqual([
      session("22222222-2222-4222-8222-222222222222"),
    ]);
    expect(writes.get(ADMIN_STATE.analytics.person)).toEqual(person());
    expect(writes.get(ADMIN_STATE.analytics.sessionsPageIndex)).toBe(1);
    expect(writes.get(ADMIN_STATE.analytics.sessionsNextCursor)).toBeNull();

    await analyticsActions.previousAnalyticsSessionsPage({}, setState);
    expect(writes.get(ADMIN_STATE.analytics.sessionsPageIndex)).toBe(0);
    expect(writes.get(ADMIN_STATE.analytics.sessions)).toEqual([session(SESSION_ID)]);
  });
});
