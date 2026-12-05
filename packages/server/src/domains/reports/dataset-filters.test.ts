import { describe, expect, it } from "vitest";
import { readClosedFilters, resolveRange } from "./dataset-filters";

/**
 * RFC-REPORTS-001 §5: "A tenant chooses which dataset and which filters that dataset allows. It cannot write SQL, a
 * filter expression it invented, or a column list that reaches outside the dataset's declared fields."
 *
 * The reader is the one place that enforces it, so these cases are the contract every dataset inherits. Validation
 * happens when the filters are read in — a dataset cannot forget to close a key by forgetting to call a method.
 */
describe("closed dataset filters", () => {
  const declared = ["audienceKey", "state", "from", "to"] as const;

  it("refuses a filter name the dataset does not declare, and names the accepted set", () => {
    expect(() => readClosedFilters("audiences.members", declared, { sql: "1=1" })).toThrow(
      /not a filter of audiences\.members/,
    );
    expect(() => readClosedFilters("audiences.members", declared, { sql: "1=1" })).toThrow(
      /allowed: audienceKey, state, from, to/,
    );
  });

  it("refuses a non-string value — the wire carries strings, so anything else bypassed the route", () => {
    expect(() =>
      readClosedFilters("audiences.members", declared, { audienceKey: { $ne: null } }),
    ).toThrow(/must be a string/);
  });

  it("treats an empty or whitespace value as 'no filter' and does not store it", () => {
    const reader = readClosedFilters("audiences.members", declared, { audienceKey: "  " });
    expect(reader.text("audienceKey")).toBeUndefined();
    expect(reader.supplied()).toEqual({});
  });

  it("restricts an enumerated filter to its closed set", () => {
    const reader = readClosedFilters("audiences.members", declared, { state: "active" });
    expect(reader.oneOf("state", ["active", "all"] as const, "membership set")).toBe("active");

    const invalid = readClosedFilters("audiences.members", declared, { state: "deleted" });
    expect(() => invalid.oneOf("state", ["active", "all"] as const, "membership set")).toThrow(
      /must be one of active, all/,
    );
  });

  it("accepts a date or a date-time and refuses anything it cannot anchor", () => {
    const day = readClosedFilters("commerce.orders", ["from"], { from: "2026-11-24" });
    expect(day.instant("from")?.toISOString()).toBe("2026-11-24T00:00:00.000Z");

    const at = readClosedFilters("commerce.orders", ["from"], {
      from: "2026-11-24T02:00:00-05:00",
    });
    expect(at.instant("from")?.toISOString()).toBe("2026-11-24T07:00:00.000Z");

    const vague = readClosedFilters("commerce.orders", ["from"], { from: "yesterday" });
    expect(() => vague.instant("from")).toThrow(/ISO 8601 date/);

    // A space-separated date-time is accepted by V8 but is not ISO 8601; it is refused rather than guessed at.
    const spaced = readClosedFilters("commerce.orders", ["from"], { from: "2026-11-24 02:00" });
    expect(() => spaced.instant("from")).toThrow(/ISO 8601 date/);

    // `Date.UTC` would normalise Feb 31 into March; a window nobody can mean is refused.
    const impossible = readClosedFilters("commerce.orders", ["from"], { from: "2026-02-31" });
    expect(() => impossible.instant("from")).toThrow(/ISO 8601 date/);
  });

  it("refuses an offset no zone could have", () => {
    // ISO 8601 offsets stop at ±14:00. `+15:00` (and `+99:00`, which the hour field would accept) is a typo that would
    // silently move an export window — by an hour in the first case, by days in the second.
    for (const offset of ["+15:00", "-15:00", "+23:00", "+99:00"]) {
      const reader = readClosedFilters("commerce.orders", ["from"], {
        from: `2026-11-24T02:00:00${offset}`,
      });
      expect(() => reader.instant("from"), offset).toThrow(/ISO 8601 date/);
    }
    // The real extremes still parse.
    const kiritimati = readClosedFilters("commerce.orders", ["from"], {
      from: "2026-11-24T02:00:00+14:00",
    });
    expect(kiritimati.instant("from")?.toISOString()).toBe("2026-11-23T12:00:00.000Z");
  });

  it("reads an offset-less date-time as UTC, whatever the process's zone is", () => {
    // The bug this pins: `new Date("2026-11-24T02:00:00")` parses in the *process's* zone, so one request names a
    // different window on a UTC container and on a developer's laptop — and the stored spec records that answer.
    const previous = process.env.TZ;
    process.env.TZ = "Pacific/Kiritimati"; // UTC+14, far enough that a local reading is even a different day
    try {
      // The premise, so the case cannot pass vacuously on a host that is already UTC:
      expect(new Date("2026-11-24T02:00:00").toISOString()).not.toBe("2026-11-24T02:00:00.000Z");

      const reader = readClosedFilters("commerce.orders", ["from"], {
        from: "2026-11-24T02:00:00",
      });
      expect(reader.instant("from")?.toISOString()).toBe("2026-11-24T02:00:00.000Z");

      const withSeconds = readClosedFilters("commerce.orders", ["from"], {
        from: "2026-11-24T02:00:30",
      });
      expect(withSeconds.instant("from")?.toISOString()).toBe("2026-11-24T02:00:30.000Z");
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it("stores the range resolved, and refuses a window that cannot contain anything", () => {
    const reader = readClosedFilters("commerce.orders", ["from", "to"], {
      from: "2026-11-24",
      to: "2026-11-25",
    });
    expect(resolveRange(reader.instant("from"), reader.instant("to"))).toEqual({
      from: "2026-11-24T00:00:00.000Z",
      to: "2026-11-25T00:00:00.000Z",
    });

    const inverted = readClosedFilters("commerce.orders", ["from", "to"], {
      from: "2026-11-25",
      to: "2026-11-24",
    });
    expect(() => resolveRange(inverted.instant("from"), inverted.instant("to"))).toThrow(
      /must be later than filters\.from/,
    );
  });

  it("returns only the filters that were supplied, so a stored spec says what was asked for", () => {
    const reader = readClosedFilters("comms.deliveries", ["channel", "status"], {
      channel: "email",
    });
    expect(reader.supplied()).toEqual({ channel: "email" });
  });
});
