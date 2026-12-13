import { describe, expect, it } from "vitest";
import {
  dateRangeProblem,
  dayAfterIso,
  dayStartIso,
  selectAllOnPage,
  submissionListQuery,
  toggleSelected,
} from "./submission-filter";

/**
 * The submissions list's query (RFC-FORM-003 §6). These are the cases a hand-built query string gets wrong:
 *
 * - the "to" day must become the **start of the next day**, because the server's `before` is exclusive; sending
 *   `30T23:59:59` drops the last second of the 30th;
 * - a cleared control must not become an empty parameter (`q=`, `after=NaN`);
 * - a keyset cursor and a "to" bound are the same predicate, so the tighter one wins instead of one silently
 *   replacing the other;
 * - a reversed range is refused in the panel, because an empty table is indistinguishable from "no responses".
 */
describe("day boundaries", () => {
  it("turns a picked day into the UTC instant it starts", () => {
    expect(dayStartIso("2026-12-01")).toBe("2026-12-01T00:00:00.000Z");
  });

  it("turns an inclusive 'to' day into the next day's start (the exclusive bound)", () => {
    expect(dayAfterIso("2026-12-01")).toBe("2026-12-02T00:00:00.000Z");
    // Month and year rollovers are the cases a `+1 day` is written wrong for.
    expect(dayAfterIso("2026-12-31")).toBe("2027-01-01T00:00:00.000Z");
    expect(dayAfterIso("2028-02-28")).toBe("2028-02-29T00:00:00.000Z");
  });

  it("ignores a value that is not a date the picker produced", () => {
    expect(dayStartIso(undefined)).toBeNull();
    expect(dayStartIso("")).toBeNull();
    expect(dayStartIso("2026-13-40")).toBeNull();
    expect(dayStartIso("yesterday")).toBeNull();
    expect(dayAfterIso("not-a-day")).toBeNull();
  });

  it("refuses a reversed range with a code, not a sentence", () => {
    // The sentence is the label bundle's (`rangeFromAfterToMessage`); this module only answers "is it reversed".
    expect(dateRangeProblem("2026-12-10", "2026-12-01")).toBe("fromAfterTo");
    expect(dateRangeProblem("2026-12-01", "2026-12-01")).toBeNull();
    expect(dateRangeProblem("", "2026-12-01")).toBeNull();
  });
});

describe("submissionListQuery", () => {
  it("builds nothing at all when no filter is set (the historical read)", () => {
    expect(submissionListQuery({})).toBe("");
    expect(submissionListQuery({ q: "   ", status: "", from: "", to: "" })).toBe("");
  });

  it("carries the status, the search and the half-open date window", () => {
    const query = submissionListQuery({
      status: "partial",
      q: " Ada Lovelace ",
      from: "2026-11-01",
      to: "2026-11-30",
    });
    const params = new URLSearchParams(query);
    expect(params.get("status")).toBe("partial");
    expect(params.get("q")).toBe("Ada Lovelace");
    expect(params.get("after")).toBe("2026-11-01T00:00:00.000Z");
    expect(params.get("before")).toBe("2026-12-01T00:00:00.000Z");
  });

  it("sends one `before`, the tighter of the 'to' bound and the keyset cursor", () => {
    const paged = new URLSearchParams(
      submissionListQuery({ to: "2026-11-30", cursor: "2026-11-15T10:00:00.000Z" }),
    );
    expect(paged.getAll("before")).toEqual(["2026-11-15T10:00:00.000Z"]);
    const wider = new URLSearchParams(
      submissionListQuery({ to: "2026-11-30", cursor: "2026-12-20T10:00:00.000Z" }),
    );
    expect(wider.getAll("before")).toEqual(["2026-12-01T00:00:00.000Z"]);
  });
});

describe("bulk selection", () => {
  it("adds and removes one id, keeping the order the operator selected in", () => {
    expect(toggleSelected([], "a", true)).toEqual(["a"]);
    expect(toggleSelected(["a"], "b", true)).toEqual(["a", "b"]);
    expect(toggleSelected(["a", "b"], "a", false)).toEqual(["b"]);
    // Toggling on an id already selected is a no-op, not a duplicate in the request body.
    expect(toggleSelected(["a"], "a", true)).toEqual(["a"]);
  });

  it("selects the page's ids, de-duplicated", () => {
    expect(selectAllOnPage(["a", "b", "a"])).toEqual(["a", "b"]);
    expect(selectAllOnPage([])).toEqual([]);
  });
});
