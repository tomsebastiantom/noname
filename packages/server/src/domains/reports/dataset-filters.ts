import { ValidationError } from "../../kernel/errors/domain-error";

/**
 * The closed filter set of one dataset (RFC-REPORTS-001 §5).
 *
 * "There is no user-written query" is the decision this file enforces. A dataset declares the filter names it accepts;
 * anything else in the request is refused by name, so a caller cannot smuggle a column, a SQL fragment or an
 * operator-shaped string into an export. Every three-value coercion in the datasets goes through here, so the rule
 * lives in one place instead of being re-implemented (and eventually forgotten) per dataset.
 *
 * Values are strings because that is what the wire carries: the workflow step's `filters` and the route body are both
 * `Record<string, string>`. An empty string means "no filter" — the contract keeps it rather than dropping it, and so
 * does this reader.
 */
export interface ClosedFilters {
  /** A single-line free value (an id, a key). `undefined` when absent or empty. */
  text(key: string): string | undefined;
  /** A value from a closed set — the typed filter. `undefined` when absent or empty. */
  oneOf<T extends string>(key: string, allowed: readonly T[], label: string): T | undefined;
  /**
   * An instant: `YYYY-MM-DD` (midnight UTC) or an ISO 8601 date-time. `null` when absent.
   *
   * A date-only value is the operator's own words ("yesterday"), so it is anchored at UTC midnight and the direction is
   * the caller's: `from` is inclusive and `to` is exclusive.
   *
   * An **offset-less** date-time is read as UTC, not as the server's local zone. `new Date("2026-11-24T02:00:00")` parses
   * in the process's zone, so the same export request would name a different window on a container in UTC and on a
   * developer's laptop in New York — and the stored spec would record the developer's answer. UTC is the only reading
   * that is the same everywhere; a caller that means another zone says so with an explicit offset.
   */
  instant(key: string): Date | null;
  /** The filters that were actually supplied, for the stored spec. Empty strings are not stored. */
  supplied(): Record<string, string>;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/;

export function readClosedFilters(
  dataset: string,
  declared: readonly string[],
  filters: Record<string, unknown> | undefined,
): ClosedFilters {
  const allowed = new Set(declared);
  const supplied: Record<string, string> = {};

  for (const [key, value] of Object.entries(filters ?? {})) {
    if (!allowed.has(key)) {
      // The refusal names the dataset and the accepted set: a typo must be loud, and the caller must not have to read
      // this file to learn what it may ask for.
      throw new ValidationError(
        `filters.${key}`,
        `is not a filter of ${dataset} (allowed: ${declared.join(", ")})`,
      );
    }
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") {
      throw new ValidationError(`filters.${key}`, "must be a string");
    }
    const trimmed = value.trim();
    if (trimmed) supplied[key] = trimmed;
  }

  function read(key: string): string | undefined {
    return supplied[key];
  }

  return {
    text: read,
    oneOf<T extends string>(key: string, values: readonly T[], label: string): T | undefined {
      const value = read(key);
      if (value === undefined) return undefined;
      const match = values.find((candidate) => candidate === value);
      if (!match) {
        throw new ValidationError(
          `filters.${key}`,
          `must be one of ${values.join(", ")} (${label})`,
        );
      }
      return match;
    },
    instant(key: string): Date | null {
      const value = read(key);
      if (value === undefined) return null;
      const parsed = parseInstant(value);
      if (!parsed) {
        throw new ValidationError(
          `filters.${key}`,
          "must be an ISO 8601 date (YYYY-MM-DD) or date-time",
        );
      }
      return parsed;
    },
    supplied() {
      return { ...supplied };
    },
  };
}

/**
 * Parse an ISO 8601 date or date-time **without** handing the string to `Date`.
 *
 * Exported because it is the domain's one instant parser: a stored range re-read at export time must mean exactly what
 * the request meant, and a second implementation (even `new Date(value)`) is where the two readings drift.
 *
 * Three reasons it is parsed by hand: an offset-less date-time would otherwise be read in the process's zone; a
 * space-separated date-time (`2026-11-24 02:00`) is accepted by V8 but is not ISO 8601 and is not accepted here; and a
 * component overflow (`2026-02-31`, `25:00`) is normalised by `Date` instead of rejected, which would silently move an
 * export window.
 */
export function parseInstant(value: string): Date | null {
  const dateOnly = DATE_ONLY.exec(value);
  if (dateOnly) {
    return buildInstant(
      Number(dateOnly[1]),
      Number(dateOnly[2]),
      Number(dateOnly[3]),
      0,
      0,
      0,
      0,
      0,
    );
  }
  const match = DATE_TIME.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, fraction, offset] = match;
  const offsetMinutes = offset && offset !== "Z" ? parseOffset(offset) : 0;
  if (offsetMinutes === null) return null;
  return buildInstant(
    Number(year),
    Number(month),
    Number(day),
    Number(hour),
    Number(minute),
    Number(second ?? "0"),
    fraction ? Number(fraction.padEnd(3, "0")) : 0,
    offsetMinutes,
  );
}

/**
 * `+05:30` → 330, `-05:00` → -300. A malformed or impossible offset is a rejected filter, not a silent UTC.
 *
 * The bound is ISO 8601's own: no real zone is further than ±14:00 from UTC, so `+15:00` (or `+99:00`, which the hour
 * field would happily accept) is a typo that would move an export window by a day, not a zone anyone lives in.
 */
function parseOffset(offset: string): number | null {
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(offset);
  if (!match) return null;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (minutes > 59) return null;
  const total = hours * 60 + minutes;
  if (total > 14 * 60) return null;
  return match[1] === "-" ? -total : total;
}

function buildInstant(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  millisecond: number,
  offsetMinutes: number,
): Date | null {
  const asUtc = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond));
  // `Date.UTC` normalises an overflow (Feb 31 becomes Mar 3), so the components have to be read back: this is what
  // turns "a value nobody can mean" into a refused filter instead of a different, plausible window.
  const roundTrips =
    asUtc.getUTCFullYear() === year &&
    asUtc.getUTCMonth() === month - 1 &&
    asUtc.getUTCDate() === day &&
    asUtc.getUTCHours() === hour &&
    asUtc.getUTCMinutes() === minute &&
    asUtc.getUTCSeconds() === second;
  if (!roundTrips) return null;
  return new Date(asUtc.getTime() - offsetMinutes * 60_000);
}

/**
 * Resolve a `from`/`to` pair into the stored, absolute range (RFC §4: "resolved at export time and stored resolved").
 *
 * A half-open range — `from` inclusive, `to` exclusive — is the only shape that tiles without double counting, which is
 * what "yesterday, then today" needs. `to <= from` is refused rather than producing an empty file that looks like "no
 * data" when it means "no such window".
 */
export function resolveRange(from: Date | null, to: Date | null): { from?: string; to?: string } {
  if (from && to && to.getTime() <= from.getTime()) {
    throw new ValidationError("filters.to", "must be later than filters.from");
  }
  return {
    ...(from ? { from: from.toISOString() } : {}),
    ...(to ? { to: to.toISOString() } : {}),
  };
}
