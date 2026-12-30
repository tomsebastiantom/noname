import { describe, expect, it } from "vitest";
import { appLocationFromHref } from "../../../platform/app-url-state";
import {
  EMPTY_ERRORS_VIEW,
  errorsPagerQuery,
  errorsRangeWindow,
  errorsViewHref,
  parseErrorsView,
} from "./errors-url";

const ISSUE_ID = "a".repeat(64);

describe("errors URL state", () => {
  it("parses allowed filters and ignores malformed values", () => {
    const view = parseErrorsView(
      appLocationFromHref(
        `/admin/settings/errors?range=7d&q=${encodeURIComponent(" pay ")}&type=console&issue=${ISSUE_ID}`,
      ),
    );
    expect(view).toEqual({ range: "7d", q: "pay", type: "console", issue: ISSUE_ID });
    expect(
      parseErrorsView(
        appLocationFromHref("/admin/settings/errors?range=all&q=&type=other&issue=nope"),
      ),
    ).toEqual(EMPTY_ERRORS_VIEW);
  });

  it("serializes filters, clears issue when filtering, and keeps unrelated params", () => {
    const base = appLocationFromHref(
      `/admin/settings/errors?range=7d&q=pay&issue=${ISSUE_ID}&walk=1&cursor=abc`,
    );
    expect(
      errorsViewHref({ ...EMPTY_ERRORS_VIEW, range: "7d", q: "pay", issue: ISSUE_ID }, base),
    ).toBe(`/admin/settings/errors?range=7d&q=pay&issue=${ISSUE_ID}&walk=1`);
    expect(
      errorsViewHref({ ...EMPTY_ERRORS_VIEW, range: "7d", q: "pay", issue: ISSUE_ID }, base, {
        clearIssue: true,
      }),
    ).toBe("/admin/settings/errors?range=7d&q=pay&walk=1");
  });

  it("computes one stable window for the pager query", () => {
    const now = new Date("2026-12-01T12:00:00.000Z");
    expect(errorsRangeWindow("24h", now)).toEqual({
      from: "2026-11-30T12:00:00.000Z",
      to: "2026-12-01T12:00:00.000Z",
    });
    expect(errorsPagerQuery({ range: "7d", q: " pay ", type: "console" }, now)).toEqual({
      from: "2026-11-24T12:00:00.000Z",
      to: "2026-12-01T12:00:00.000Z",
      q: "pay",
      type: "console",
    });
  });
});
