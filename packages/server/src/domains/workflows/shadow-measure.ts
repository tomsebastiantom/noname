import type { MachineEngine } from "../machines/ports";
import {
  createShadowRecorder,
  createTransitionShadow,
  type ShadowCounters,
  type ShadowObservation,
  type TransitionShadow,
} from "../machines/transition-shadow";
import { createDocumentTransitionComputer } from "./document-computer";
import type { MachineDocumentResolver } from "./machine-version-map";
import type { WorkflowRunStore } from "./ports";

/**
 * The **shadow measurement** — RFC-WORKFLOW-006 §7 step 4's second half, and RFC-001 §6's load harness for the inline
 * model.
 *
 * The shadow itself (`domains/machines/transition-shadow.ts`) answers "do the two computers agree?". This module answers
 * the question the cutover is actually gated on: **at what cost?** It drives a representative commerce transition
 * sequence through the real engine with the shadow attached, and reports the three numbers RFC §7 step 4 names:
 *
 * | Number | What it is, and why this one |
 * |---|---|
 * | **p95 shadow latency** | the wall-clock cost of one shadowed computation, i.e. the cost a cutover would put *inside* the request (the shadow is a workflow run: create + advance + read back) |
 * | **write amplification** | `(run rows + timeline events) / transition` — RFC-001 §6's "a row write per transition at peak", and RFC-006 §4 D6's "~6–10 writes for a cart transition", measured instead of assumed |
 * | **mismatch count** | the gate with no tolerance: a single unexplained disagreement says the migration would change outcomes |
 *
 * **It runs without a database.** The stores are the in-memory ports the repo already ships (`memory-store.ts`,
 * `machines/memory-storage.ts`), the documents are the seeded commerce machines' real translations, and the engine is the
 * real `createMachineEngine` orchestrator. That makes the numbers reproducible in a test and in `scripts/measure-machine-shadow.mts`
 * — and it means the numbers are **in-process cost**, not deployed cost: the deployment's p95 needs the same harness over
 * the Postgres store, which is why the result says which store it measured (see the L31 brief, §"the numbers you still owe").
 *
 * **The budget is a value, not a sentence.** {@link SHADOW_MEASURE_BUDGET} is the gate the result is judged against, and
 * the p95 ceiling is derived rather than picked: a DB-backed store costs ~3 ms per write (~8 writes for a cart transition)
 * ≈ 24 ms, so 25 ms is "the cutover's added cost stays inside one round-trip-per-write budget". An in-memory run is far
 * below it; a deployment that is not is a candidate for keeping inline mode off the request path (RFC-001 §6's exception).
 */

/** One transition of the representative sequence. */
export interface ShadowSequenceStep {
  event: string;
  params: Record<string, unknown>;
}

/**
 * A **representative commerce transition sequence**: the cart's own lifecycle, in the order commerce drives it.
 *
 * `active --checkout_reserving--> checkout_pending --checkout_started--> awaiting_payment
 *  --PAYMENT_SUCCEEDED--> paid --REFUND_ORDER--> refund_pending --REFUND_CONFIRMED--> refunded`
 *
 * Chosen because it is the *money* path (RFC-001 §6's concern is checkout latency), it crosses the guarded transition
 * (`PAYMENT_SUCCEEDED`, the one whose declared equivalence is `unproven`), and it ends in a terminal state so each
 * repetition starts a fresh instance. The params are the shapes commerce actually sends: the guard needs a matching
 * checkout amount/currency, which is the realistic case the parity harness already exercises.
 */
export const COMMERCE_SHADOW_SEQUENCE: readonly ShadowSequenceStep[] = [
  { event: "checkout_reserving", params: { reservationId: "res-1" } },
  { event: "checkout_started", params: { sessionId: "sess-1" } },
  { event: "PAYMENT_SUCCEEDED", params: { amount: 2500, currency: "CAD" } },
  { event: "REFUND_ORDER", params: { reason: "customer_request" } },
  { event: "REFUND_CONFIRMED", params: { refundRef: "re_1" } },
];

/** The context each repetition starts from: the cart's own shape, with the amount the guard will compare against. */
export const COMMERCE_SHADOW_CONTEXT: Record<string, unknown> = {
  ownerUserId: "user-l30",
  checkoutAmount: 2500,
  checkoutCurrency: "CAD",
};

export interface ShadowMeasureBudget {
  /** Hard ceiling on unexplained disagreements and shadow failures. RFC §7 step 4 says **0**. */
  maxMismatches: number;
  /** p95 of one shadowed computation, in milliseconds. */
  p95LatencyMs: number;
  /** Rows + events written per shadowed transition (`run rows + timeline events`). */
  maxWritesPerTransition: number;
}

export const SHADOW_MEASURE_BUDGET: ShadowMeasureBudget = {
  maxMismatches: 0,
  // ~3 ms per store write × ~8 writes for a cart transition ≈ 24 ms: the cutover's added cost must stay inside one
  // round-trip-per-write budget, not "as long as it takes".
  p95LatencyMs: 25,
  // **Measured, not assumed**: one translated cart transition writes 1 run row, 1 claim, ~4.6 run saves and ~8.2 timeline
  // events = **14.8 rows+events** (L30's harness), against RFC-006 §4 D6's estimate of "~6–10". The ceiling is that number
  // with one write of headroom, so a regression (an extra event per step, a second save) fails the gate.
  maxWritesPerTransition: 16,
};

/** Writes counted per transition, named so "write amplification" is a decomposition and not one opaque number. */
export interface ShadowWriteCounts {
  createRun: number;
  claimRun: number;
  saveRun: number;
  appendEvent: number;
  /** Everything else that mutates the workflow store (published definitions etc.). Should not move during a measure. */
  other: number;
}

const MUTATING_METHODS = [
  "createRun",
  "claimRun",
  "claimDueRuns",
  "saveRun",
  "appendEvent",
  "cancelRun",
  "reclaimExpiredLeases",
  "createDefinition",
  "markPublished",
  "markRetired",
  "purgeFinishedBefore",
] as const;

/**
 * Wrap a store so every write is counted. A `Proxy` rather than a hand-written façade, because a façade drifts from the
 * port: a method added to `WorkflowRunStore` would be silently uncounted here, and the write number would quietly improve.
 */
export function countStoreWrites(store: WorkflowRunStore): {
  store: WorkflowRunStore;
  counts: () => ShadowWriteCounts;
} {
  const counts: ShadowWriteCounts = {
    createRun: 0,
    claimRun: 0,
    saveRun: 0,
    appendEvent: 0,
    other: 0,
  };
  const wrapped = new Proxy(store, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== "function") return value;
      const method = property as string;
      if (!(MUTATING_METHODS as readonly string[]).includes(method)) {
        return value.bind(target);
      }
      return (...args: unknown[]) => {
        if (method === "createRun") counts.createRun += 1;
        else if (method === "claimRun" || method === "claimDueRuns") counts.claimRun += 1;
        else if (method === "saveRun") counts.saveRun += 1;
        else if (method === "appendEvent") counts.appendEvent += 1;
        else counts.other += 1;
        return (value as (...input: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as WorkflowRunStore;
  return { store: wrapped, counts: () => ({ ...counts }) };
}

export interface ShadowMeasureDeps {
  orgId: string;
  /** The workflow store the shadow's runs are written to (in memory for the reproducible run; Postgres for a deployment). */
  store: WorkflowRunStore;
  /** The pinned `(machine, version, event)` → document lookup (`createMachineDocumentResolver`). */
  resolver: MachineDocumentResolver;
  /**
   * Build the live engine with the shadow attached. A factory rather than an engine value, because the shadow must exist
   * before the engine does — and a harness that took a pre-built engine could not prove the engine ever saw the shadow.
   */
  createEngine: (shadow: TransitionShadow) => Pick<MachineEngine, "start" | "transition">;
  budget?: ShadowMeasureBudget;
  /** How many times the sequence is driven. Each repetition starts a fresh cart instance. Default 20. */
  repetitions?: number;
  sequence?: readonly ShadowSequenceStep[];
  context?: Record<string, unknown>;
  /**
   * Wait for each comparison before driving the next transition (default `true`).
   *
   * This is the difference between two honest numbers, and the gate is the first one: **the cost a cutover adds to one
   * request**, measured with one shadow in flight. With `false`, the harness drives all transitions and flushes once at the
   * end, so up to the shadow's in-flight cap of workflow runs share the event loop; that figure (~200 ms p95 in-process) is
   * the *contended* cost of a detached shadow at that concurrency, and it is the reason the shadow must not be awaited on
   * the request path. Both are reported; only the single-flight one is gated, because it is the number the inline cutover
   * would actually pay.
   */
  settleEachTransition?: boolean;
}

export interface Percentiles {
  p50: number;
  p95: number;
  max: number;
}

export interface ShadowMeasureSummary {
  /** How many live transitions the harness drove. */
  transitions: number;
  /** `single-flight` = one comparison in flight at a time (the gated cost); `contended` = the detached shadow's backlog. */
  mode: "single-flight" | "contended";
  /** How many shadowed computations the recorder saw (one per live transition, unless the cap dropped one). */
  observations: number;
  /** Runs the shadow created in the workflow store. Must equal `transitions` — that is the occurrence gate's shape. */
  shadowRuns: number;
  counters: ShadowCounters;
  /** Round every observed duration, in milliseconds. */
  shadowLatencyMs: Percentiles;
  /** The live (XState) computer's cost for the same transitions, for the comparison. */
  liveLatencyMs: Percentiles;
  writes: ShadowWriteCounts & {
    /** `run rows + timeline events` per transition: the number RFC-001 §6 asks for. */
    perTransition: number;
    total: number;
  };
  /** Distinct occurrence identities seen: one per transition, no repeats. */
  distinctOccurrences: number;
  /** The verdict classes present, so a reader sees `known:self_transition 3` rather than only a zero mismatch count. */
  classes: Record<string, number>;
  budget: ShadowMeasureBudget;
  gates: {
    mismatchesZero: boolean;
    latencyWithinCeiling: boolean;
    writesWithinBudget: boolean;
    occurrenceOnePerTransition: boolean;
    ok: boolean;
  };
  problems: string[];
}

/** Nearest-rank percentile over an already sorted array (no interpolation: the p95 must be an observation, not an average). */
export function percentile(sortedAscending: readonly number[], p: number): number {
  if (sortedAscending.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sortedAscending.length);
  const index = Math.min(Math.max(rank - 1, 0), sortedAscending.length - 1);
  return sortedAscending[index] ?? 0;
}

function percentiles(values: readonly number[]): Percentiles {
  const sorted = [...values].sort((left, right) => left - right);
  return {
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    max: round(sorted[sorted.length - 1] ?? 0),
  };
}

function round(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}

/** Judge a measured summary against the budget. Pure, so the script, the test and the docs read the same gate. */
export function evaluateShadowBudget(summary: {
  transitions: number;
  shadowRuns: number;
  counters: ShadowCounters;
  shadowLatencyMs: Percentiles;
  writes: { perTransition: number };
  distinctOccurrences: number;
  budget: ShadowMeasureBudget;
}): { gates: ShadowMeasureSummary["gates"]; problems: string[] } {
  const problems: string[] = [];
  const mismatchesZero = summary.counters.notAgreeing === 0;
  if (!mismatchesZero) {
    problems.push(
      `${summary.counters.notAgreeing} transition(s) did not agree (${summary.counters.mismatch} mismatch, ${summary.counters.shadowFailure} shadow failure)`,
    );
  }
  const latencyWithinCeiling = summary.shadowLatencyMs.p95 <= summary.budget.p95LatencyMs;
  if (!latencyWithinCeiling) {
    problems.push(
      `p95 ${summary.shadowLatencyMs.p95} ms exceeds the ceiling of ${summary.budget.p95LatencyMs} ms`,
    );
  }
  const writesWithinBudget = summary.writes.perTransition <= summary.budget.maxWritesPerTransition;
  if (!writesWithinBudget) {
    problems.push(
      `${summary.writes.perTransition} writes per transition exceeds the budget of ${summary.budget.maxWritesPerTransition}`,
    );
  }
  const occurrenceOnePerTransition =
    summary.shadowRuns === summary.transitions &&
    summary.distinctOccurrences === summary.transitions;
  if (!occurrenceOnePerTransition) {
    problems.push(
      `occurrence gate: ${summary.shadowRuns} shadow run(s) and ${summary.distinctOccurrences} distinct occurrence(s) for ${summary.transitions} transition(s)`,
    );
  }
  const gates = {
    mismatchesZero,
    latencyWithinCeiling,
    writesWithinBudget,
    occurrenceOnePerTransition,
    ok: mismatchesZero && latencyWithinCeiling && writesWithinBudget && occurrenceOnePerTransition,
  };
  return { gates, problems };
}

/**
 * Drive the sequence through the live engine with the shadow attached, then summarise.
 *
 * The order is the point: the shadow is created first, the engine is built **with** it, every transition is driven through
 * the engine (so the shadow is exercised by the live path and nothing else), then `flush()` waits for the detached
 * comparisons before anything is counted.
 */
export async function measureMachineShadow(deps: ShadowMeasureDeps): Promise<ShadowMeasureSummary> {
  const budget = deps.budget ?? SHADOW_MEASURE_BUDGET;
  const repetitions = deps.repetitions ?? 20;
  const sequence = deps.sequence ?? COMMERCE_SHADOW_SEQUENCE;
  const context = deps.context ?? COMMERCE_SHADOW_CONTEXT;

  // The counting store wraps the same store the shadow writes to, and the documents are expected to be published already: a
  // run that publishes here would count those writes against the transitions.
  const counting = countStoreWrites(deps.store);
  const recorder = createShadowRecorder({ keep: repetitions * sequence.length + 10 });
  const computer = createDocumentTransitionComputer({
    store: counting.store,
    resolver: deps.resolver,
  });
  const shadow = createTransitionShadow({ computer, recorder });
  const engine = deps.createEngine(shadow);

  let transitions = 0;
  const settleEach = deps.settleEachTransition ?? true;
  for (let repetition = 0; repetition < repetitions; repetition += 1) {
    const instance = await engine.start(deps.orgId, "cart", { ...context });
    for (const step of sequence) {
      // A rejection would mean the sequence and the machine disagree; the harness must not paper over it, so the
      // transition is still driven (and counted) and the summary will carry any mismatch the shadow sees.
      await engine
        .transition(deps.orgId, instance.id, step.event, { ...step.params })
        .catch(() => undefined);
      transitions += 1;
      if (settleEach) await shadow.flush();
    }
  }
  // Quiescence: every detached comparison finished before any number is read.
  await shadow.flush();

  const observations = shadow.observations();
  const counters = shadow.counters();
  const writeCounts = counting.counts();
  const eventWrites = writeCounts.appendEvent;
  const rowWrites = writeCounts.createRun + writeCounts.claimRun + writeCounts.saveRun;
  const total = eventWrites + rowWrites + writeCounts.other;
  const occurrences = new Set(observations.map((observation) => observation.occurrenceKey));

  const summary: ShadowMeasureSummary = {
    transitions,
    mode: settleEach ? "single-flight" : "contended",
    observations: observations.length,
    // The run count is read from the counter, not from the store's list: a run the store cannot list (a Postgres window
    // with a different read path) would otherwise make the occurrence gate vacuous.
    shadowRuns: writeCounts.createRun,
    counters,
    shadowLatencyMs: percentiles(observations.map((observation) => observation.durationMs)),
    liveLatencyMs: percentiles(observations.map((observation) => observation.liveDurationMs)),
    writes: {
      ...writeCounts,
      total,
      perTransition: transitions === 0 ? 0 : round(total / transitions),
    },
    distinctOccurrences: occurrences.size,
    classes: mismatchClasses(observations),
    budget,
    gates: {
      mismatchesZero: false,
      latencyWithinCeiling: false,
      writesWithinBudget: false,
      occurrenceOnePerTransition: false,
      ok: false,
    },
    problems: [],
  };
  const judged = evaluateShadowBudget(summary);
  summary.gates = judged.gates;
  summary.problems = judged.problems;
  return summary;
}

/** The measurement as the text a ledger and an operator read: the numbers first, then the gate, then the decomposition. */
export function formatShadowMeasure(summary: ShadowMeasureSummary): string {
  const verdict = summary.gates.ok ? "BUDGET OK" : "BUDGET FAILED";
  const lines = [
    `Machine→workflow shadow measurement — ${verdict} (${summary.mode})`,
    `  transitions ${summary.transitions} · observations ${summary.observations} · shadow runs ${summary.shadowRuns} · distinct occurrences ${summary.distinctOccurrences}`,
    `  shadow latency p50 ${summary.shadowLatencyMs.p50} ms · p95 ${summary.shadowLatencyMs.p95} ms · max ${summary.shadowLatencyMs.max} ms (ceiling ${summary.budget.p95LatencyMs} ms)`,
    `  live latency   p50 ${summary.liveLatencyMs.p50} ms · p95 ${summary.liveLatencyMs.p95} ms · max ${summary.liveLatencyMs.max} ms`,
    `  write amplification ${summary.writes.perTransition} rows+events per transition (budget ${summary.budget.maxWritesPerTransition}): ${summary.writes.total} total = ${summary.writes.createRun} createRun + ${summary.writes.claimRun} claim + ${summary.writes.saveRun} saveRun + ${summary.writes.appendEvent} events + ${summary.writes.other} other`,
    `  agreement ${summary.counters.agreement} · known difference ${summary.counters.knownDifference} · mismatch ${summary.counters.mismatch} · shadow failure ${summary.counters.shadowFailure} · dropped ${summary.counters.dropped}`,
    `  classes: ${
      Object.entries(summary.classes)
        .map(([name, count]) => `${name} ${count}`)
        .join(" · ") || "none"
    }`,
    `  gates: mismatch 0 ${summary.gates.mismatchesZero ? "OK" : "FAILED"} · p95 ≤ ${summary.budget.p95LatencyMs} ms ${summary.gates.latencyWithinCeiling ? "OK" : "FAILED"} · writes ≤ ${summary.budget.maxWritesPerTransition} ${summary.gates.writesWithinBudget ? "OK" : "FAILED"} · one run per occurrence ${summary.gates.occurrenceOnePerTransition ? "OK" : "FAILED"}`,
  ];
  if (!summary.gates.ok) {
    lines.push("", "Problems:");
    for (const problem of summary.problems) lines.push(`- ${problem}`);
  }
  return lines.join("\n");
}

/** The mismatch classes present in a run of observations, for the evidence table (never a bare count). */
export function mismatchClasses(
  observations: readonly ShadowObservation[],
): Record<string, number> {
  const classes: Record<string, number> = {};
  for (const observation of observations) {
    if (observation.outcome === "mismatch") {
      for (const mismatch of observation.mismatches) {
        classes[mismatch] = (classes[mismatch] ?? 0) + 1;
      }
    } else if (observation.outcome === "known_difference") {
      const key = `known:${observation.knownDifference ?? "unknown"}`;
      classes[key] = (classes[key] ?? 0) + 1;
    } else if (observation.outcome === "shadow_failure") {
      const key = `failure:${observation.failure?.kind ?? "unknown"}`;
      classes[key] = (classes[key] ?? 0) + 1;
    }
  }
  return classes;
}
