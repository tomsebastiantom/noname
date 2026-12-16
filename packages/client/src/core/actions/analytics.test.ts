import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  fetchAnalyticsEvents: vi.fn(),
  fetchAnalyticsAggregations: vi.fn(),
}));

vi.mock("../../data/analytics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../data/analytics")>();
  return {
    ...actual,
    fetchAnalyticsEvents: mocks.fetchAnalyticsEvents,
    fetchAnalyticsAggregations: mocks.fetchAnalyticsAggregations,
  };
});

import { analyticsActions, resetAnalyticsPagerForTests } from "./analytics";

function event(eventId: string) {
  return { eventId };
}

beforeEach(() => {
  resetAnalyticsPagerForTests();
  mocks.fetchAnalyticsEvents.mockReset();
  mocks.fetchAnalyticsAggregations.mockReset();
});

describe("analytics events pagination through the shared CursorPager", () => {
  it("loads the first page without a cursor and Next from the server nextCursor", async () => {
    mocks.fetchAnalyticsEvents
      .mockResolvedValueOnce({ items: [event("e1")], nextCursor: "cursor-2" })
      .mockResolvedValueOnce({ items: [event("e2")], nextCursor: null })
      .mockResolvedValueOnce({ items: [event("e1")], nextCursor: "cursor-2" });
    mocks.fetchAnalyticsAggregations.mockResolvedValueOnce([{ key: "page_view", count: 2 }]);
    const writes = new Map<string, unknown>();
    const setState = (path: string, value: unknown) => writes.set(path, value);

    await analyticsActions.loadAnalyticsAdmin({}, setState);

    expect(mocks.fetchAnalyticsEvents).toHaveBeenCalledWith({}, { signal: expect.anything() });
    expect(mocks.fetchAnalyticsAggregations).toHaveBeenCalledWith("eventType", 50);
    expect(writes.get(ADMIN_STATE.analytics.events)).toEqual([event("e1")]);
    expect(writes.get(ADMIN_STATE.analytics.nextCursor)).toBe("cursor-2");
    expect(writes.get(ADMIN_STATE.analytics.pageCursors)).toEqual([null]);
    expect(writes.get(ADMIN_STATE.analytics.aggregations)).toEqual([
      { key: "page_view", count: 2 },
    ]);

    await analyticsActions.nextAnalyticsEventsPage({}, setState);

    expect(mocks.fetchAnalyticsEvents).toHaveBeenLastCalledWith(
      { cursor: "cursor-2" },
      { signal: expect.anything() },
    );
    expect(writes.get(ADMIN_STATE.analytics.events)).toEqual([event("e2")]);
    expect(writes.get(ADMIN_STATE.analytics.pageCursors)).toEqual([null, "cursor-2"]);
    expect(writes.get(ADMIN_STATE.analytics.nextCursor)).toBeNull();

    // On the final page Next is a no-op; Previous replays the saved first-page (null) cursor.
    await analyticsActions.nextAnalyticsEventsPage({}, setState);
    expect(mocks.fetchAnalyticsEvents).toHaveBeenCalledTimes(2);
    await analyticsActions.previousAnalyticsEventsPage({}, setState);
    expect(mocks.fetchAnalyticsEvents).toHaveBeenLastCalledWith({}, { signal: expect.anything() });
    expect(writes.get(ADMIN_STATE.analytics.pageCursors)).toEqual([null]);
  });

  it("keeps the current events and shows the error when Next fails", async () => {
    mocks.fetchAnalyticsEvents
      .mockResolvedValueOnce({ items: [event("e1")], nextCursor: "cursor-2" })
      .mockRejectedValueOnce(new Error("network down"));
    mocks.fetchAnalyticsAggregations.mockResolvedValueOnce([]);
    const writes = new Map<string, unknown>();
    const setState = (path: string, value: unknown) => writes.set(path, value);

    await analyticsActions.loadAnalyticsAdmin({}, setState);
    await analyticsActions.nextAnalyticsEventsPage({}, setState);

    expect(writes.get(ADMIN_STATE.analytics.events)).toEqual([event("e1")]);
    expect(writes.get(ADMIN_STATE.analytics.error)).toBe("network down");
  });

  it("keeps the current page and history when a refresh (reload) fails", async () => {
    mocks.fetchAnalyticsEvents
      .mockResolvedValueOnce({ items: [event("e1")], nextCursor: "cursor-2" })
      .mockResolvedValueOnce({ items: [event("e2")], nextCursor: "cursor-3" })
      .mockRejectedValueOnce(new Error("refresh down"));
    mocks.fetchAnalyticsAggregations.mockResolvedValue([]);
    const writes = new Map<string, unknown>();
    const setState = (path: string, value: unknown) => writes.set(path, value);

    await analyticsActions.loadAnalyticsAdmin({}, setState);
    await analyticsActions.nextAnalyticsEventsPage({}, setState);
    await analyticsActions.loadAnalyticsAdmin({}, setState);

    expect(writes.get(ADMIN_STATE.analytics.events)).toEqual([event("e2")]);
    expect(writes.get(ADMIN_STATE.analytics.nextCursor)).toBe("cursor-3");
    expect(writes.get(ADMIN_STATE.analytics.pageCursors)).toEqual([null, "cursor-2"]);
    expect(writes.get(ADMIN_STATE.analytics.error)).toBe("refresh down");
  });
});
