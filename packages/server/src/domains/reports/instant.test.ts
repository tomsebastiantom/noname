import { describe, expect, it } from "vitest";
import { EXPORT_TIMEZONE, formatInstant, formatOptionalInstant } from "./instant";

/**
 * RFC-REPORTS-001 §6, third trap: "ISO 8601 **with the tenant's offset** …, not UTC `Z` and not a locale format."
 *
 * `toISOString()` fails this in the one way that matters: it renders every instant in UTC, so a file exported for a
 * tenant in New York says `07:00Z` for what the operator did at 02:00. These cases pin the offset, the DST behaviour and
 * the honest current answer (`+00:00`) while tenant settings still have no timezone column.
 */
describe("export timestamps (RFC-REPORTS-001 §6)", () => {
  it("renders the tenant's offset for the instant, not UTC with a Z", () => {
    expect(formatInstant(new Date("2026-11-25T07:00:00.000Z"), "America/New_York")).toBe(
      "2026-11-25T02:00:00-05:00",
    );
    expect(formatInstant(new Date("2026-11-25T07:00:00.000Z"), "Asia/Kolkata")).toBe(
      "2026-11-25T12:30:00+05:30",
    );
  });

  it("uses the offset that applied to each instant across a DST boundary", () => {
    // Same wall clock, different side of the 2026 US DST change: one file, two offsets.
    expect(formatInstant(new Date("2026-03-07T07:00:00.000Z"), "America/New_York")).toBe(
      "2026-03-07T02:00:00-05:00",
    );
    expect(formatInstant(new Date("2026-07-04T07:00:00.000Z"), "America/New_York")).toBe(
      "2026-07-04T03:00:00-04:00",
    );
  });

  it("keeps the offset explicit when the zone is UTC — the current answer until tenant settings carry a zone", () => {
    expect(EXPORT_TIMEZONE).toBe("UTC");
    expect(formatInstant(new Date("2026-11-25T07:00:00.000Z"), EXPORT_TIMEZONE)).toBe(
      "2026-11-25T07:00:00+00:00",
    );
  });

  it("is strict RFC 3339, not a locale string and not 'Invalid Date'", () => {
    const rendered = formatInstant(new Date("2026-01-02T03:04:05.678Z"), "UTC");
    expect(rendered).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
    // A locale format would contain a month name or a comma; a bare `toISOString()` would end in `Z`.
    expect(rendered).not.toContain("Z");
    expect(rendered).not.toMatch(/[A-Za-z]{3}/);
  });

  it("writes an empty cell for an absent timestamp instead of 'null' or 'Invalid Date'", () => {
    expect(formatOptionalInstant(null, "UTC")).toBe("");
    expect(formatOptionalInstant(undefined, "UTC")).toBe("");
    expect(formatOptionalInstant(new Date("2026-11-25T07:00:00.000Z"), "UTC")).toBe(
      "2026-11-25T07:00:00+00:00",
    );
  });

  it("fails with the domain's coded error on a zone the runtime does not know, rather than rendering the wrong one", () => {
    // An unknown zone is a stored-format violation, not a 500 with a raw `RangeError` the HTTP envelope cannot describe:
    // falling back to UTC would silently render every row in the wrong zone, which is worse than failing the export.
    expect(() => formatInstant(new Date("2026-11-25T07:00:00.000Z"), "Mars/Olympus")).toThrow(
      expect.objectContaining({ code: "CONTRACT_VIOLATION", httpStatus: 500 }),
    );
    expect(() => formatInstant(new Date("2026-11-25T07:00:00.000Z"), "Mars/Olympus")).toThrow(
      /report timezone "Mars\/Olympus"/,
    );
    // A zone this runtime does know keeps working after the failure: the cache must not have been poisoned.
    expect(formatInstant(new Date("2026-11-25T07:00:00.000Z"), "UTC")).toBe(
      "2026-11-25T07:00:00+00:00",
    );
  });
});
