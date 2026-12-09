/**
 * **The estate measurement's arithmetic, as a value** (RFC-WORKFLOW-006 §13.4.1, L31 round 3).
 *
 * `scripts/measure-runtime-estate-pg.mts` was the gate of record and could not pass its own occurrence gate: it inserted 30
 * instrumentation runs under the same `occurrenceKey` prefix it then counted, so `runs === transitions + 30` always, and its
 * write figure counted inserted rows instead of the §13.3 statement count. A script whose gates are untestable is how that
 * happened, so the counting, the gates and the ceiling moved here — pure functions over plain values — and the script is
 * left with I/O only.
 *
 * ### What the gates mean, and what they do not
 *
 * | Gate | Honest meaning |
 * |---|---|
 * | `mismatch` / `rejections` / `failures` / `documents` | **the semantic gate**: each document answer equals its declared edge (target, or a refusal for the guard probe). This is the cutover's evidence of record. |
 * | `runsPersisted` | every compute persisted its run. It is **true by construction** — the script creates one run per compute through the store — so it is a wiring check, not a uniqueness claim. |
 * | `distinctOccurrences` | the occurrence keys the script asked for came back distinct as values. Also by construction for the script's own keys. |
 * | `ceiling` | p95 of the whole compute, against `2 × 14.8 × measuredWriteCostMs`. The **concurrency** property (two attempts racing one occurrence, one commit) is not measurable here: it is covered by `domains/runtime/cutover-attempts.test.ts`, which runs without a database. |
 *
 * ### The write figure, stated honestly
 *
 * `rowsPerTransition` is **inserted rows + events per transition** — a row count. §13.3's `14.8` is a **statement** count
 * (createRun + claimRun + saveRun updates + appendEvents) taken by a counting store; a database row count cannot see the
 * updates, so the two numbers are not the same quantity and the older `13.78` figure is **not** reproduced by this module.
 * The ceiling keeps 14.8 as §13.3 measured it — it is the budget's input, and `deploymentCeilingMs` is stated once here.
 */

/** §13.3's measured statement writes per transition: the deployment ceiling's input, not a row count. */
export const WRITES_PER_TRANSITION = 14.8;
/** Headroom factor over the measured write cost (§13.3's `deploymentCeilingMs`). */
export const CEILING_HEADROOM = 2;

/**
 * The `occurrenceKey` prefix of the runs a measurement **counts**.
 *
 * `measure:<aggregate>-v<version>-<state>-<event>-<n>:1` — one per transition the measurement drives.
 */
export const MEASUREMENT_MARKER = "measure:";

/**
 * The `occurrenceKey` prefix of the runs the measurement writes **to measure the write cost** (30 single INSERTs before the
 * sweep). It must not match {@link MEASUREMENT_MARKER}: `measure-write-cost:` has no colon after `measure`, so the two
 * populations are disjoint by construction — which is the defect this constant exists to prevent from recurring.
 */
export const WRITE_COST_MARKER = "measure-write-cost:";

/** `LIKE` pattern for the counted population. */
export function measurementLikePattern(): string {
  return `${MEASUREMENT_MARKER}%`;
}

/** `LIKE` pattern for the instrumentation rows, purged before the counted population is read. */
export function writeCostLikePattern(): string {
  return `${WRITE_COST_MARKER}%`;
}

/** Is this `occurrenceKey` one of the measurement's counted transitions (and not instrumentation)? */
export function isMeasurementRow(occurrenceKey: string): boolean {
  return occurrenceKey.startsWith(MEASUREMENT_MARKER);
}

/** Is this `occurrenceKey` an instrumentation row that must never be counted? */
export function isWriteCostRow(occurrenceKey: string): boolean {
  return occurrenceKey.startsWith(WRITE_COST_MARKER);
}

/**
 * The deployment ceiling: `2 × 14.8 × the deployment's measured write cost`, in milliseconds.
 *
 * Only meaningful against a **database** store. The in-process harness gates a 70 ms absolute bound because its writes are
 * free; judging a Postgres run by that bound measures the network, not the code (the round-2 review's finding).
 */
export function deploymentCeilingMs(measuredWriteCostMs: number): number {
  return round(CEILING_HEADROOM * WRITES_PER_TRANSITION * measuredWriteCostMs);
}

/** One edge probe: what was expected, what the document answered, and how long the whole compute took. */
export type EstateProbe = {
  /** `"cart v1 active --addToCart--> active"` — for the report's failure lines. */
  edge: string;
  occurrenceKey: string;
  durationMs: number;
} & (
  | { expected: { kind: "target"; target: string }; answered: "transitioned"; toState: string }
  | { expected: { kind: "target"; target: string }; answered: "rejected"; reason: string }
  | { expected: { kind: "target"; target: string }; answered: "failed"; error: string }
  | {
      expected: { kind: "target"; target: string };
      answered: "threw";
      message: string;
      missingDocument: boolean;
    }
  | { expected: { kind: "refusal" }; answered: "transitioned"; toState: string }
  | { expected: { kind: "refusal" }; answered: "rejected"; reason: string }
  | { expected: { kind: "refusal" }; answered: "failed"; error: string }
  | { expected: { kind: "refusal" }; answered: "threw"; message: string; missingDocument: boolean }
);

export interface EstateMeasureInput {
  probes: readonly EstateProbe[];
  /** Runs persisted for the **counted** population (instrumentation excluded by the caller). */
  runs: number;
  /** Timeline events persisted for those runs. */
  events: number;
  measuredWriteCostMs: number;
}

export interface EstateSummary {
  transitions: number;
  runs: number;
  events: number;
  distinctOccurrences: number;
  /** Inserted rows + events per transition — **a row count**, not §13.3's statement count. */
  rowsPerTransition: number;
  measuredWriteCostMs: number;
  ceilingMs: number;
  latencyMs: { p50: number; p95: number; max: number };
  mismatch: number;
  unexpectedRejection: number;
  guardRefusals: number;
  failure: number;
  noDocument: number;
  gates: {
    mismatch: boolean;
    rejections: boolean;
    failures: boolean;
    documents: boolean;
    runsPersisted: boolean;
    distinctOccurrences: boolean;
    ceiling: boolean;
  };
  errors: string[];
  ok: boolean;
}

export function summariseEstateMeasure(input: EstateMeasureInput): EstateSummary {
  let mismatch = 0;
  let unexpectedRejection = 0;
  let guardRefusals = 0;
  let failure = 0;
  let noDocument = 0;
  const errors: string[] = [];

  for (const probe of input.probes) {
    if (probe.answered === "threw") {
      if (probe.missingDocument) {
        noDocument += 1;
      } else {
        failure += 1;
      }
      errors.push(`${probe.edge} threw: ${probe.message}`);
      continue;
    }
    if (probe.answered === "failed") {
      failure += 1;
      errors.push(`${probe.edge} failed: ${probe.error}`);
      continue;
    }
    if (probe.expected.kind === "refusal") {
      if (probe.answered === "rejected") {
        guardRefusals += 1;
      } else {
        // A guarded edge **took** a mismatched payment: that is a semantic divergence, not a refusal.
        mismatch += 1;
        errors.push(`${probe.edge} took a mismatch (answered ${probe.answered})`);
      }
      continue;
    }
    if (probe.answered === "rejected") {
      unexpectedRejection += 1;
      errors.push(`${probe.edge} rejected: ${probe.reason}`);
      continue;
    }
    if (probe.toState !== probe.expected.target) {
      mismatch += 1;
      errors.push(`${probe.edge} -> ${probe.toState} (declared ${probe.expected.target})`);
    }
  }

  const latencyMs = percentiles(input.probes.map((probe) => probe.durationMs));
  const ceilingMs = deploymentCeilingMs(input.measuredWriteCostMs);
  const distinctOccurrences = new Set(input.probes.map((probe) => probe.occurrenceKey)).size;
  const transitions = input.probes.length;

  const gates = {
    mismatch: mismatch === 0,
    rejections: unexpectedRejection === 0,
    failures: failure === 0,
    documents: noDocument === 0,
    // By construction (one run per compute through the store): a wiring check, and said so in the report.
    runsPersisted: input.runs === transitions,
    distinctOccurrences: distinctOccurrences === transitions,
    ceiling: latencyMs.p95 <= ceilingMs,
  };

  return {
    transitions,
    runs: input.runs,
    events: input.events,
    distinctOccurrences,
    rowsPerTransition: transitions === 0 ? 0 : round((input.runs + input.events) / transitions),
    measuredWriteCostMs: round(input.measuredWriteCostMs),
    ceilingMs,
    latencyMs,
    mismatch,
    unexpectedRejection,
    guardRefusals,
    failure,
    noDocument,
    gates,
    errors,
    ok: Object.values(gates).every(Boolean),
  };
}

/** p50/p95/max of a sample, rounded to 0.01 ms. Empty input answers zeros (a measurement with no samples is not a pass). */
export function percentiles(samples: readonly number[]): { p50: number; p95: number; max: number } {
  if (samples.length === 0) return { p50: 0, p95: 0, max: 0 };
  const sorted = [...samples].sort((left, right) => left - right);
  const at = (fraction: number): number =>
    sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))] ?? 0;
  return { p50: round(at(0.5)), p95: round(at(0.95)), max: round(sorted.at(-1) ?? 0) };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
