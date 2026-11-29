import { describe, expect, it } from "vitest";
import { dateRangeFromQuery, parseLimit, parseOptionalDate } from "./query-filters";

function context(query: Record<string, string>) {
  return { req: { query: (key: string) => query[key] } } as never;
}

describe("parseOptionalDate", () => {
  it("accepts an ISO date", () => {
    expect(parseOptionalDate("2026-11-01T00:00:00Z", "from")).toEqual(
      new Date("2026-11-01T00:00:00Z"),
    );
  });

  it("rejects an unparseable date instead of passing Invalid Date into the query", () => {
    expect(() => parseOptionalDate("yesterday", "from")).toThrowError(/valid date/);
  });

  it("treats an empty value as absent", () => {
    expect(parseOptionalDate("", "from")).toBeUndefined();
    expect(parseOptionalDate(undefined, "from")).toBeUndefined();
  });
});

describe("parseLimit", () => {
  it("caps the limit", () => {
    expect(parseLimit("9999")).toBe(500);
  });

  it("rejects zero, negative and non-integer limits", () => {
    expect(() => parseLimit("0")).toThrowError(/positive integer/);
    expect(() => parseLimit("-3")).toThrowError(/positive integer/);
    expect(() => parseLimit("1.5")).toThrowError(/positive integer/);
  });

  it("treats an absent limit as undefined", () => {
    expect(parseLimit(undefined)).toBeUndefined();
    expect(parseLimit("")).toBeUndefined();
  });
});

describe("dateRangeFromQuery", () => {
  const now = new Date("2026-11-29T12:00:00Z");

  it("returns the range and rejects an inverted one", () => {
    expect(
      dateRangeFromQuery(
        context({ from: "2026-11-01T00:00:00Z", to: "2026-11-28T00:00:00Z" }),
        now,
      ),
    ).toEqual({ from: new Date("2026-11-01T00:00:00Z"), to: new Date("2026-11-28T00:00:00Z") });

    expect(() =>
      dateRangeFromQuery(
        context({ from: "2026-11-28T00:00:00Z", to: "2026-11-01T00:00:00Z" }),
        now,
      ),
    ).toThrowError(/before/);
  });

  it("rejects a future end date", () => {
    expect(() => dateRangeFromQuery(context({ to: "2027-01-01T00:00:00Z" }), now)).toThrowError(
      /future/,
    );
  });
});
