import { describe, expect, it } from "vitest";
import { evaluateRetentionThresholds, RETENTION_TRIGGERS } from "./retention-thresholds";

describe("retention thresholds (SRV-DO-09)", () => {
  const triggers = RETENTION_TRIGGERS;

  it("reports nothing when every table is under both limits", () => {
    expect(
      evaluateRetentionThresholds(
        [
          { table: "schedule_runs", rows: 17_000, bytes: 9 * 1024 ** 2 },
          { table: "comms_deliveries", rows: 10, bytes: 1024 },
        ],
        triggers,
      ),
    ).toEqual([]);
  });

  it("reports a row breach with the measure and the limit", () => {
    const breaches = evaluateRetentionThresholds(
      [{ table: "schedule_runs", rows: 1_000_001, bytes: 1024 }],
      triggers,
    );
    expect(breaches).toEqual([
      { table: "schedule_runs", reason: "rows", actual: 1_000_001, limit: 1_000_000 },
    ]);
  });

  it("reports a byte breach independently of the row count", () => {
    const breaches = evaluateRetentionThresholds(
      [{ table: "comms_deliveries", rows: 5, bytes: 5 * 1024 ** 3 + 1 }],
      triggers,
    );
    expect(breaches.map((breach) => breach.reason)).toEqual(["bytes"]);
  });

  it("is not a breach at exactly the limit", () => {
    expect(
      evaluateRetentionThresholds(
        [{ table: "schedule_runs", rows: 1_000_000, bytes: 5 * 1024 ** 3 }],
        triggers,
      ),
    ).toEqual([]);
  });

  it("treats a table that does not exist yet as absent, not empty", () => {
    // A deployment that has never created comms_deliveries must not be warned about it.
    expect(
      evaluateRetentionThresholds([{ table: "schedule_runs", rows: 1, bytes: 1 }], triggers),
    ).toEqual([]);
  });
});
