import { describe, expect, it } from "vitest";
import { appLocationFromHref } from "../../../platform/app-url-state";
import {
  EMPTY_REQUESTS_VIEW,
  parseRequestsView,
  requestRangeWindow,
  requestsListFilters,
  requestsViewHref,
  requestsViewWindow,
} from "./requests-url";

const TRACE = "a".repeat(32);
const SESSION = "11111111-1111-4111-8111-111111111111";
const FROM = "2025-12-01T00:00:00.000Z";
const TO = "2025-12-02T00:00:00.000Z";

function locate(search: string) {
  return { pathname: "/admin/settings/requests", search, hash: "" };
}

describe("requests URL state", () => {
  it("parses filters, cursor and trace/session selection", () => {
    const view = parseRequestsView(
      locate(
        `?range=7d&from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}&outcome=rejected&route=${encodeURIComponent(" /api/cart ")}&minDurationMs=10&maxDurationMs=500&traceId=${TRACE}&sessionId=${SESSION.toUpperCase()}&cursor=c1&trace=${TRACE}`,
      ),
    );
    expect(view).toEqual({
      range: "7d",
      from: FROM,
      to: TO,
      outcome: "rejected",
      route: "/api/cart",
      minDurationMs: "10",
      maxDurationMs: "500",
      traceId: TRACE,
      sessionId: SESSION,
      cursor: "c1",
      trace: TRACE,
    });
  });

  it("discards unknown/malformed values without throwing", () => {
    const view = parseRequestsView(
      locate(
        `?range=all&outcome=slow&from=bad&to=bad&minDurationMs=x&maxDurationMs=-1&traceId=nope&sessionId=nope&trace=nope&cursor=${"c".repeat(3000)}`,
      ),
    );
    expect(view).toEqual(EMPTY_REQUESTS_VIEW);
  });

  it("serializes the view, resets the cursor when a filter changes, and preserves unrelated params", () => {
    const location = locate("?walk=1&cursor=old");
    const view = {
      ...EMPTY_REQUESTS_VIEW,
      from: FROM,
      to: TO,
      outcome: "error" as const,
      route: "/api/checkout",
      traceId: TRACE,
      sessionId: SESSION,
      cursor: null,
      trace: TRACE,
    };
    const href = requestsViewHref(view, location);
    const url = new URL(href, "http://app.invalid");
    expect(url.searchParams.get("walk")).toBe("1");
    expect(url.searchParams.get("cursor")).toBeNull();
    expect(url.searchParams.get("outcome")).toBe("error");
    expect(url.searchParams.get("route")).toBe("/api/checkout");
    expect(url.searchParams.get("traceId")).toBe(TRACE);
    expect(url.searchParams.get("sessionId")).toBe(SESSION);
    expect(url.searchParams.get("trace")).toBe(TRACE);
    expect(url.searchParams.get("range")).toBeNull();
    // The serialized URL restores the same view after reload/Back.
    expect(parseRequestsView(appLocationFromHref(href))).toEqual(view);
  });

  it("turns the view into typed list filters and omits blanks", () => {
    const window = { from: FROM, to: TO };
    expect(
      requestsListFilters(
        {
          ...EMPTY_REQUESTS_VIEW,
          from: FROM,
          to: TO,
          outcome: "ok",
          route: " /api/x ",
          minDurationMs: "100",
          maxDurationMs: "2000",
          traceId: TRACE,
          sessionId: SESSION,
        },
        window,
      ),
    ).toEqual({
      from: FROM,
      to: TO,
      outcome: "ok",
      route: "/api/x",
      minDurationMs: 100,
      maxDurationMs: 2000,
      traceId: TRACE,
      sessionId: SESSION,
    });
    expect(requestsListFilters(EMPTY_REQUESTS_VIEW, window)).toEqual(window);
  });

  it("computes concrete windows and prefers the URL's from/to", () => {
    const now = new Date("2025-12-10T12:00:00.000Z");
    expect(requestRangeWindow("1h", now)).toEqual({
      from: "2025-12-10T11:00:00.000Z",
      to: "2025-12-10T12:00:00.000Z",
    });
    expect(requestRangeWindow("30d", now).from).toBe("2025-11-10T12:00:00.000Z");
    expect(requestsViewWindow({ range: "1h", from: FROM, to: TO }, now)).toEqual({
      from: FROM,
      to: TO,
    });
  });
});
