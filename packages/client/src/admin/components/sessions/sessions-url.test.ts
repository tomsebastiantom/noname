import { describe, expect, it } from "vitest";
import { appLocationFromHref } from "../../../platform/app-url-state";
import {
  EMPTY_SESSIONS_VIEW,
  parseSessionsView,
  sessionRangeWindow,
  sessionsViewHref,
  sessionsViewWindow,
} from "./sessions-url";

const SESSION = "11111111-1111-4111-8111-111111111111";
const TRACE = "a".repeat(32);
const FROM = "2026-12-01T00:00:00.000Z";
const TO = "2026-12-02T00:00:00.000Z";

function locate(search: string) {
  return { pathname: "/admin/settings/sessions", search, hash: "" };
}

describe("sessions URL state", () => {
  it("parses every filter and selection key, normalizing the session id and trimming text", () => {
    const view = parseSessionsView(
      locate(
        `?range=7d&from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}&q=${encodeURIComponent("  jane ")}&session=${SESSION.toUpperCase()}&tab=replay&at=1700000000000&cursor=c1&timelineCursor=t1&errorsCursor=e1&requestsCursor=r1&outcome=error&route=${encodeURIComponent(" /api/x ")}&minDurationMs=100&maxDurationMs=2000&traceId=${TRACE}`,
      ),
    );
    expect(view).toEqual({
      range: "7d",
      from: FROM,
      to: TO,
      q: "jane",
      session: SESSION,
      tab: "replay",
      at: 1700000000000,
      cursor: "c1",
      timelineCursor: "t1",
      errorsCursor: "e1",
      requestsCursor: "r1",
      outcome: "error",
      route: "/api/x",
      minDurationMs: "100",
      maxDurationMs: "2000",
      traceId: TRACE,
    });
  });

  it("falls back to safe defaults for unknown, malformed or oversized values", () => {
    const view = parseSessionsView(
      locate(
        `?range=all&from=not-a-date&to=1700000000000&session=nope&tab=unknown&at=-2&cursor=${"x".repeat(3000)}&outcome=slow&minDurationMs=abc&maxDurationMs=-5&traceId=notatrace`,
      ),
    );
    expect(view).toEqual(EMPTY_SESSIONS_VIEW);
    expect(parseSessionsView(locate("")).from).toBeNull();
  });

  it("writes the whole view, omits defaults and clears null fields while preserving unrelated query keys", () => {
    const location = locate("?walk=1&cursor=old");
    const href = sessionsViewHref(
      {
        ...EMPTY_SESSIONS_VIEW,
        from: FROM,
        to: TO,
        q: " jane ",
        session: SESSION,
        tab: "errors",
        cursor: "c1",
        timelineCursor: "t1",
        outcome: "error",
        route: "/api/x",
      },
      location,
    );
    const url = new URL(href, "http://app.invalid");
    expect(url.searchParams.get("walk")).toBe("1");
    expect(url.searchParams.get("from")).toBe(FROM);
    expect(url.searchParams.get("to")).toBe(TO);
    expect(url.searchParams.get("q")).toBe("jane");
    expect(url.searchParams.get("session")).toBe(SESSION);
    expect(url.searchParams.get("tab")).toBe("errors");
    expect(url.searchParams.get("cursor")).toBe("c1");
    expect(url.searchParams.get("timelineCursor")).toBe("t1");
    expect(url.searchParams.get("outcome")).toBe("error");
    expect(url.searchParams.get("route")).toBe("/api/x");
    expect(url.searchParams.get("range")).toBeNull();
    expect(url.searchParams.get("at")).toBeNull();

    const cleared = sessionsViewHref(
      { ...EMPTY_SESSIONS_VIEW, from: FROM, to: TO, q: "", cursor: null, tab: "timeline" },
      location,
    );
    const clearedUrl = new URL(cleared, "http://app.invalid");
    expect(clearedUrl.searchParams.get("cursor")).toBeNull();
    expect(clearedUrl.searchParams.get("q")).toBeNull();
    expect(clearedUrl.searchParams.get("tab")).toBeNull();
    expect(clearedUrl.searchParams.get("walk")).toBe("1");
  });

  it("round-trips through parse and serialization (reload / Back-Forward restore)", () => {
    const view = parseSessionsView(
      locate(
        `?range=24h&from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}&session=${SESSION}&tab=requests&requestsCursor=r1&outcome=rejected&route=${encodeURIComponent("/api/y")}&traceId=${TRACE}`,
      ),
    );
    const href = sessionsViewHref(view, locate("?walk=1"));
    expect(parseSessionsView(appLocationFromHref(href))).toEqual(view);
  });

  it("computes concrete windows bounded to each range and prefers the URL's from/to", () => {
    const now = new Date("2026-12-10T12:00:00.000Z");
    expect(sessionRangeWindow("1h", now)).toEqual({
      from: "2026-12-10T11:00:00.000Z",
      to: "2026-12-10T12:00:00.000Z",
    });
    expect(sessionRangeWindow("30d", now).from).toBe("2026-11-10T12:00:00.000Z");
    expect(sessionsViewWindow({ range: "1h", from: FROM, to: TO }, now)).toEqual({
      from: FROM,
      to: TO,
    });
    expect(sessionsViewWindow({ range: "7d", from: null, to: null }, now).from).toBe(
      "2026-12-03T12:00:00.000Z",
    );
  });
});
