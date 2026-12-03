/**
 * Retention triggers (SRV-DO-09).
 *
 * The decision is **not** to sweep yet — measured, the tables are small — but "revisit when a table crosses a stated size" only works if something states it and
 * something checks it. That is what this module is for: the thresholds live here, in one place, and the scheduled check reads them.
 *
 * The numbers come from the measurement recorded in the register (2026-12-02): `schedule_runs` 11,632 rows / 6.0 MB over ~20 days, ~580 rows/day, so ~17k rows /
 * 9 MB at 30 days; `documents` 61 rows; `document_ops` 499. The trigger is two orders of magnitude above today's usage, which is why doing nothing is defensible
 * rather than lazy — and a warning at that ceiling is what keeps the decision from rotting silently.
 */

export type RetentionTable = "schedule_runs" | "comms_deliveries";

export interface RetentionMeasurement {
  table: RetentionTable;
  rows: number;
  bytes: number;
}

export interface RetentionLimits {
  rows: number;
  bytes: number;
}

/** One million rows or five gigabytes, per the recorded decision. */
export const RETENTION_LIMITS: RetentionLimits = {
  rows: 1_000_000,
  bytes: 5 * 1024 ** 3,
};

export interface RetentionVerdict {
  table: RetentionTable;
  rows: number;
  bytes: number;
  /** True when either limit is crossed: the size at which sweeping is reconsidered. */
  crossed: boolean;
  /** Human-readable reasons, empty when nothing is crossed. */
  reasons: string[];
}

const megabytes = (bytes: number) => Math.round((bytes / 1024 ** 2) * 10) / 10;

/**
 * Compare measurements against the limits. Pure, so the rule can be tested without a database and the scheduled check cannot disagree with the tests about what
 * "crossed" means.
 */
export function evaluateRetentionTriggers(
  measurements: readonly RetentionMeasurement[],
  limits: RetentionLimits = RETENTION_LIMITS,
): RetentionVerdict[] {
  return measurements.map((measurement) => {
    const reasons: string[] = [];
    if (measurement.rows > limits.rows) {
      reasons.push(`${measurement.rows} rows exceeds ${limits.rows}`);
    }
    if (measurement.bytes > limits.bytes) {
      reasons.push(`${megabytes(measurement.bytes)} MB exceeds ${megabytes(limits.bytes)} MB`);
    }
    return {
      table: measurement.table,
      rows: measurement.rows,
      bytes: measurement.bytes,
      crossed: reasons.length > 0,
      reasons,
    };
  });
}
