import { describe, expect, it } from "vitest";
import {
  evaluateRetentionTriggers,
  RETENTION_LIMITS,
  type RetentionMeasurement,
} from "./retention-triggers";

/**
 * SRV-DO-09: the decision is "do not sweep yet, revisit at a stated size". The rule that decides *revisit* therefore has to be exact — an off-by-one here either
 * warns about tables that are fine or stays quiet about one that is not.
 */
describe("retention triggers", () => {
  const measure = (
    table: "schedule_runs" | "comms_deliveries",
    rows: number,
    bytes: number,
  ): RetentionMeasurement => ({
    table,
    rows,
    bytes,
  });

  it("does not fire below either limit", () => {
    const [verdict] = evaluateRetentionTriggers([measure("schedule_runs", 11_632, 6 * 1024 ** 2)]);

    expect(verdict?.crossed).toBe(false);
    expect(verdict?.reasons).toEqual([]);
  });

  it("fires when the row limit is exceeded, and says by how much", () => {
    const [verdict] = evaluateRetentionTriggers([
      measure("schedule_runs", RETENTION_LIMITS.rows + 1, 1024),
    ]);

    expect(verdict?.crossed).toBe(true);
    expect(verdict?.reasons[0]).toMatch(/rows exceeds/);
  });

  it("fires when the byte limit is exceeded even if the row count is modest", () => {
    const [verdict] = evaluateRetentionTriggers([
      measure("comms_deliveries", 500, RETENTION_LIMITS.bytes + 1),
    ]);

    expect(verdict?.crossed).toBe(true);
    expect(verdict?.reasons[0]).toMatch(/MB exceeds/);
  });

  it("treats exactly the limit as not crossed — the trigger is 'crosses', not 'reaches'", () => {
    const [verdict] = evaluateRetentionTriggers([
      measure("schedule_runs", RETENTION_LIMITS.rows, RETENTION_LIMITS.bytes),
    ]);

    expect(verdict?.crossed).toBe(false);
  });

  it("judges each table on its own", () => {
    const verdicts = evaluateRetentionTriggers([
      measure("schedule_runs", 10, 1024),
      measure("comms_deliveries", RETENTION_LIMITS.rows + 5, 1024),
    ]);

    expect(verdicts.map((verdict) => verdict.crossed)).toEqual([false, true]);
  });
});
