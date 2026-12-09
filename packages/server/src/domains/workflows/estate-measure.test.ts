import { describe, expect, it } from "vitest";
import {
  deploymentCeilingMs,
  type EstateProbe,
  isMeasurementRow,
  isWriteCostRow,
  measurementLikePattern,
  percentiles,
  summariseEstateMeasure,
  writeCostLikePattern,
} from "./estate-measure";

/**
 * The estate measurement's arithmetic (RFC-WORKFLOW-006 §13.4.1, L31 round 3).
 *
 * These cases exist because the first committed script could not pass its own gate: it counted its 30 **instrumentation** runs
 * into the transition population (so `runs === transitions + 30`, always failing), and its write figure was a row count
 * labelled with a statement-count number. Both properties are arithmetic, so they are tested here instead of being trusted to
 * a script nobody can run in a lane without a database.
 */

function targetProbe(overrides: Partial<EstateProbe> = {}): EstateProbe {
  return {
    edge: "cart v1 active --addToCart--> active",
    occurrenceKey: "measure:cart-v1-active-addToCart-0:1",
    durationMs: 10,
    expected: { kind: "target", target: "active" },
    answered: "transitioned",
    toState: "active",
    ...overrides,
  } as EstateProbe;
}

function refusalProbe(overrides: Partial<EstateProbe> = {}): EstateProbe {
  return {
    edge: "cart v1 awaiting_payment --PAYMENT_SUCCEEDED--> paid (refusal probe)",
    occurrenceKey: "measure:cart-v1-awaiting_payment-PAYMENT_SUCCEEDED-refusal:1",
    durationMs: 10,
    expected: { kind: "refusal" },
    answered: "rejected",
    reason: "Event PAYMENT_SUCCEEDED was rejected in state awaiting_payment",
    ...overrides,
  } as EstateProbe;
}

describe("the measurement's counted population", () => {
  it("keeps the write-cost instrumentation out of the counted population", () => {
    // The defect: both used `measure:` and the 30 INSERTs landed in the run count.
    expect(isMeasurementRow("measure:cart-v1-active-addToCart-0:1")).toBe(true);
    expect(isMeasurementRow("measure-write-cost:0:1")).toBe(false);
    expect(isWriteCostRow("measure-write-cost:0:1")).toBe(true);
    expect(isWriteCostRow("measure:cart-v1-active-addToCart-0:1")).toBe(false);
    expect(measurementLikePattern()).toBe("measure:%");
    expect(writeCostLikePattern()).toBe("measure-write-cost:%");
  });

  it("fails the runsPersisted gate when instrumentation rows leak into the count", () => {
    const probes = [targetProbe(), targetProbe({ occurrenceKey: "measure:x-1:1" })];
    // Two computes, but the caller counted 32 rows (the 30 write-cost INSERTs leaked in): the gate must say no.
    const leaked = summariseEstateMeasure({ probes, runs: 32, events: 4, measuredWriteCostMs: 20 });
    expect(leaked.gates.runsPersisted).toBe(false);
    expect(leaked.ok).toBe(false);

    const counted = summariseEstateMeasure({ probes, runs: 2, events: 4, measuredWriteCostMs: 20 });
    expect(counted.gates.runsPersisted).toBe(true);
    // Inserted rows + events per transition — a row count, and three per transition here (1 run + 2 events).
    expect(counted.rowsPerTransition).toBe(3);
  });
});

describe("the semantic gate", () => {
  it("passes a clean sweep: every declared target taken, every guard probe refused", () => {
    const summary = summariseEstateMeasure({
      probes: [targetProbe(), refusalProbe()],
      runs: 2,
      events: 6,
      measuredWriteCostMs: 20,
    });
    expect(summary).toMatchObject({
      transitions: 2,
      mismatch: 0,
      unexpectedRejection: 0,
      guardRefusals: 1,
      failure: 0,
      noDocument: 0,
      ok: true,
    });
    expect(summary.errors).toEqual([]);
  });

  it("counts a wrong target as a mismatch", () => {
    const summary = summariseEstateMeasure({
      probes: [targetProbe({ answered: "transitioned", toState: "paid" })],
      runs: 1,
      events: 3,
      measuredWriteCostMs: 20,
    });
    expect(summary.mismatch).toBe(1);
    expect(summary.ok).toBe(false);
    expect(summary.errors[0]).toContain("declared active");
  });

  it("counts a target the document refused as an unexpected rejection, and a taken probe as a mismatch", () => {
    const refused = summariseEstateMeasure({
      probes: [targetProbe({ answered: "rejected", reason: "Event addToCart was rejected" })],
      runs: 1,
      events: 3,
      measuredWriteCostMs: 20,
    });
    expect(refused.unexpectedRejection).toBe(1);
    expect(refused.ok).toBe(false);

    // A guard probe that **succeeded** is the guard diverging: the one thing the refusal probe exists to catch.
    const taken = summariseEstateMeasure({
      probes: [refusalProbe({ answered: "transitioned", toState: "paid" })],
      runs: 1,
      events: 3,
      measuredWriteCostMs: 20,
    });
    expect(taken.mismatch).toBe(1);
    expect(taken.guardRefusals).toBe(0);
    expect(taken.ok).toBe(false);
  });

  it("separates a missing document from a computation failure", () => {
    const missing = summariseEstateMeasure({
      probes: [
        targetProbe({
          answered: "threw",
          message: "no published translated document serves cart v1 event addToCart",
          missingDocument: true,
        }),
      ],
      runs: 0,
      events: 0,
      measuredWriteCostMs: 20,
    });
    expect(missing.noDocument).toBe(1);
    expect(missing.failure).toBe(0);
    expect(missing.gates.documents).toBe(false);
    expect(missing.gates.failures).toBe(true);

    const failed = summariseEstateMeasure({
      probes: [
        targetProbe({ answered: "failed", error: "document failed at step transform: boom" }),
      ],
      runs: 1,
      events: 2,
      measuredWriteCostMs: 20,
    });
    expect(failed.failure).toBe(1);
    expect(failed.gates.failures).toBe(false);
  });
});

describe("the cost gate", () => {
  it("states the deployment ceiling from the measured write cost, not a laptop bound", () => {
    expect(deploymentCeilingMs(22.8)).toBe(674.88);
    const p95 = (ms: number): EstateProbe[] => [
      targetProbe({ durationMs: ms }),
      targetProbe({ durationMs: ms, occurrenceKey: "measure:b:1" }),
    ];
    // 338 ms p95 at 22.8 ms/write: inside the ceiling, outside the in-process 70 ms bound (which is not applied here).
    const inside = summariseEstateMeasure({
      probes: [
        ...p95(338),
        ...p95(300).map((probe, index) => ({ ...probe, occurrenceKey: `measure:c-${index}:1` })),
      ],
      runs: 4,
      events: 8,
      measuredWriteCostMs: 22.8,
    });
    expect(inside.latencyMs.p95).toBe(338);
    expect(inside.ceilingMs).toBe(674.88);
    expect(inside.gates.ceiling).toBe(true);
    expect(inside.ok).toBe(true);

    const over = summariseEstateMeasure({
      probes: p95(700),
      runs: 2,
      events: 4,
      measuredWriteCostMs: 22.8,
    });
    expect(over.gates.ceiling).toBe(false);
    expect(over.ok).toBe(false);
  });

  it("computes percentiles over the sample, rounded", () => {
    expect(percentiles([])).toEqual({ p50: 0, p95: 0, max: 0 });
    expect(percentiles([1, 2, 3, 4, 5])).toEqual({ p50: 3, p95: 5, max: 5 });
    expect(percentiles([0.1234, 9.8765])).toEqual({ p50: 0.12, p95: 9.88, max: 9.88 });
  });

  it("does not claim the concurrency property it cannot measure", () => {
    // Two probes for one occurrence key: distinctOccurrences is 1, so that gate fails — and the report's own words say the
    // raced-attempt property is `cutover-attempts.test.ts`'s, not this measurement's.
    const summary = summariseEstateMeasure({
      probes: [targetProbe(), targetProbe()],
      runs: 2,
      events: 6,
      measuredWriteCostMs: 20,
    });
    expect(summary.distinctOccurrences).toBe(1);
    expect(summary.gates.distinctOccurrences).toBe(false);
  });
});
