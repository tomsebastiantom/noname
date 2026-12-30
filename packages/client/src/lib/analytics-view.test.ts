import { describe, expect, it } from "vitest";
import {
  DEFAULT_ANALYTICS_VIEW,
  analyticsLoadParams,
  analyticsRangeWindow,
  analyticsViewSearch,
  classifyAnalyticsSearch,
  parseAnalyticsView,
} from "./analytics-view";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

describe("analytics URL state", () => {
  it("defaults to the Overview & Events tab over the last seven days", () => {
    expect(parseAnalyticsView("")).toEqual(DEFAULT_ANALYTICS_VIEW);
    expect(DEFAULT_ANALYTICS_VIEW.tab).toBe("events");
    expect(DEFAULT_ANALYTICS_VIEW.range).toBe("7d");
  });

  it("round-trips the tab, window, filters, page size, chunk toggle and selected journey", () => {
    const view = {
      tab: "people" as const,
      range: "30d" as const,
      eventType: "forms.submitted",
      eventSource: "server" as const,
      query: "maria@example.com",
      session: SESSION_ID,
      pageSize: 100,
      includeReplayChunks: true,
    };
    const search = analyticsViewSearch(view);
    expect(parseAnalyticsView(search)).toEqual(view);
    expect(search).toContain("tab=people");
    expect(search).toContain("session=");
    expect(search).toContain("chunks=1");
  });

  it("ignores malformed values instead of sending them to the API", () => {
    expect(parseAnalyticsView("?tab=admin&range=1y&source=edge")).toEqual({
      ...DEFAULT_ANALYTICS_VIEW,
    });
    expect(parseAnalyticsView("?session=not-a-session&pageSize=999")).toMatchObject({
      session: "",
      pageSize: 50,
    });
  });

  it("turns presets into a concrete window and keeps an all-time view unbounded", () => {
    const now = new Date("2026-12-08T12:00:00.000Z");
    expect(analyticsRangeWindow("24h", now)).toEqual({
      from: "2026-12-07T12:00:00.000Z",
      to: "2026-12-08T12:00:00.000Z",
    });
    expect(analyticsRangeWindow("7d", now).from).toBe("2026-12-01T12:00:00.000Z");
    expect(analyticsRangeWindow("30d", now).from).toBe("2026-11-08T12:00:00.000Z");
    expect(analyticsRangeWindow("all", now)).toEqual({});
  });

  it("classifies a search into a session, email, user id or an invalid entry", () => {
    expect(classifyAnalyticsSearch("")).toBe("empty");
    expect(classifyAnalyticsSearch(SESSION_ID)).toBe("session");
    expect(classifyAnalyticsSearch("maria@example.com")).toBe("email");
    expect(classifyAnalyticsSearch("maria.smith_1")).toBe("user");
    expect(classifyAnalyticsSearch("Maria Smith")).toBe("invalid");
    expect(classifyAnalyticsSearch("not-an-email@")).toBe("invalid");
  });

  it("builds action params from the same concrete window shown in the URL", () => {
    const bounds = {
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-08T00:00:00.000Z",
    };
    expect(
      analyticsLoadParams(
        {
          ...DEFAULT_ANALYTICS_VIEW,
          eventType: "page_view",
          eventSource: "frontend",
          query: "maria",
          includeReplayChunks: true,
          pageSize: 25,
        },
        bounds,
      ),
    ).toEqual({
      tab: "events",
      range: "7d",
      ...bounds,
      eventType: "page_view",
      eventSource: "frontend",
      query: "maria",
      pageSize: 25,
      includeInternal: true,
    });
  });
});
