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
   * An instant: `YYYY-MM-DD` (midnight UTC) or a full ISO 8601 date-time with an optional offset. `null` when absent.
   *
   * A date-only value is the operator's own words ("yesterday"), so it is anchored at UTC midnight and the direction is
   * the caller's: `from` is inclusive and `to` is exclusive.
   */
  instant(key: string): Date | null;
  /** The filters that were actually supplied, for the stored spec. Empty strings are not stored. */
  supplied(): Record<string, string>;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/;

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

function parseInstant(value: string): Date | null {
  if (DATE_ONLY.test(value)) {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }
  if (!DATE_TIME.test(value)) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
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
