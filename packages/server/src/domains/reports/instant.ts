/**
 * Timestamps in an export file (RFC-REPORTS-001 §6, third trap).
 *
 * The rule is "ISO 8601 with the tenant's offset", not UTC `Z` and not a locale format: the operator asked for
 * *yesterday*, so the file must be readable as their yesterday. `Date.prototype.toISOString()` answers a different
 * question — it always renders the same instant in UTC and hides the offset entirely.
 *
 * **The tenant's zone is not available in this tree yet.** Tenant settings have no timezone column (verified: the tenant
 * and tenant-registry schemas carry none), which is the same blocker RFC §2.2 recorded when the CSV slice landed. Every
 * dataset therefore stores `timezone: "UTC"` in its spec, and this function renders that as `+00:00` rather than `Z`:
 * the offset is explicit and parseable, and when tenant settings gain a zone the *stored spec and this one function* are
 * what change — not four datasets. That is the whole reason this is a function and not four `toISOString()` calls.
 */

import { ContractError } from "../../kernel/errors/domain-error";

/**
 * The zone every dataset writes into its stored spec, in one place.
 *
 * Tenant settings have no timezone column, so this is the honest current answer rather than four hard-coded strings:
 * when the setting lands, the spec's `timezone` becomes the tenant's and only this constant and the datasets' `resolve`
 * call sites change.
 */
export const EXPORT_TIMEZONE = "UTC";

/** Formatter per zone: constructing one is far more expensive than using one, and a spec can name any IANA zone. */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone);
  if (cached) return cached;
  let created: Intl.DateTimeFormat;
  try {
    created = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      // `en-US` defaults to h12 with a day-period; h23 keeps midnight as 00 and never renders 24:00.
      hourCycle: "h23",
    });
  } catch (cause) {
    // An unknown zone is a **stored-format** violation (a spec naming a zone this runtime does not know), so it surfaces
    // as the domain's coded 500 rather than a bare `RangeError` that the HTTP envelope cannot describe. Swallowing it and
    // falling back to UTC would render every row in the wrong zone, which is worse than failing the export.
    throw new ContractError(`report timezone "${timeZone}"`, [
      cause instanceof Error ? cause.message : String(cause),
    ]);
  }
  formatters.set(timeZone, created);
  return created;
}

function offsetLabel(instant: Date, parts: Intl.DateTimeFormatPart[]): string {
  const read = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";
  // The wall clock as if it were UTC, minus the instant itself, is the zone's offset at *that* instant — so a DST
  // boundary inside one export renders each row with the offset that applied to it, not one blanket offset per file.
  const wallClockAsUtc = Date.UTC(
    Number(read("year")),
    Number(read("month")) - 1,
    Number(read("day")),
    Number(read("hour")),
    Number(read("minute")),
    Number(read("second")),
  );
  const offsetMinutes = Math.round(
    (wallClockAsUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60_000,
  );
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absolute = Math.abs(offsetMinutes);
  const hours = String(Math.floor(absolute / 60)).padStart(2, "0");
  const minutes = String(absolute % 60).padStart(2, "0");
  return `${sign}${hours}:${minutes}`;
}

/**
 * `2026-11-25T02:00:00-05:00` for a zone, `2026-11-25T07:00:00+00:00` for UTC.
 *
 * Throws on an unknown zone (`Intl`'s own `RangeError`): a stored spec naming a zone this runtime does not know is a
 * deployment fault worth failing loudly, and swallowing it would silently render every row in the wrong zone.
 */
export function formatInstant(instant: Date, timeZone: string): string {
  const formatter = formatterFor(timeZone);
  const parts = formatter.formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";
  const segments = [
    read("year"),
    "-",
    read("month"),
    "-",
    read("day"),
    "T",
    read("hour"),
    ":",
    read("minute"),
    ":",
    read("second"),
    offsetLabel(instant, parts),
  ];
  return segments.join("");
}

/** A nullable timestamp column: an absent value is an empty cell, never the string "null" or "Invalid Date". */
export function formatOptionalInstant(instant: Date | null | undefined, timeZone: string): string {
  return instant ? formatInstant(instant, timeZone) : "";
}
