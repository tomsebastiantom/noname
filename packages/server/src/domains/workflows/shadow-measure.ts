import type { MachineDefinition } from "@noname/contracts";
import { noteSwallowed } from "../../platform/swallowed";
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
import { machineTable } from "./translate-parity";

/**
 * The **shadow measurement** — RFC-WORKFLOW-006 §7 step 4's second half.
 *
 * The shadow (`domains/machines/transition-shadow.ts`) answers "do the two computers agree?". This module answers the cost
 * question the cutover is gated on: **p95 latency, write amplification and mismatch count over every edge the machine
 * declares**, judged against a budget that is a value.
 *
 * ### What it measures, and what it deliberately does not
 *
 * It drives two phases against the **real** engine with the shadow attached:
 *
 * 1. an **edge sweep** — every `(state, event)` transition of every supplied machine (enumerated by `machineTable`, the same
 *    read the parity harness uses), each driven on an instance seeded in `state`, so coverage is not a claim but a count
 *    (`coverage.exercised / coverage.enumerated`);
 * 2. the **money path** — `checkout_reserving → checkout_started → PAYMENT_SUCCEEDED → REFUND_ORDER → REFUND_CONFIRMED` from
 *    a fresh cart, once per repetition, asserting the cart reaches `refunded` and that the live path refused nothing.
 *
 * `shadowRuns` (from the counting store) must equal the transitions driven: that is the occurrence gate's shape.
 *
 * **This is not RFC-001 §6's load harness, and it does not claim to be** (round 2, P1-3). RFC-001 §6 asks for a deployment
 * load harness on the checkout path; none exists in this repository, and a lane may not start a stack. What this is: an
 * in-process cost measurement over the real runner and the real translated documents, which is the executable budget until
 * the deployment form exists. The operating doc records the substitution and what the deployment form still owes.
 *
 * ### The latency gate is machine-relative, because absolute milliseconds are not portable
 *
 * The first version of this file gated an absolute p95 (25 ms) that a clean machine missed at 31.3 ms while the same code
 * measured 9–15 ms here: the number is wall clock, and a budget in milliseconds is a budget on the *reviewer's host*
 * (round 2, P1-1). The gate is therefore the **ratio** `p95(shadow) / p95(live)` — both figures come from the same host in the
 * same run, so a slower machine raises both and the ratio stays comparable (measured 22–26× here). The absolute ceiling stays
 * as a sanity bound at **≥2× the worst observation** on the reference class, and the reference class is stated rather than
 * assumed: a laptop-class dev machine, Node 24, in-memory stores, no other workload (the suite does not hold the gate — see
 * `machine-shadow.test.ts`).
 *
 * ### The deployment ceiling has its own basis, and the arithmetic lives here
 *
 * Writes per transition is the quantity that does not depend on the host: **14.8** measured (1 `createRun` + 1 `claimRun` +
 * 4.6 `saveRun` + 8.2 `appendEvent`). A deployment's added latency is that write count times *that deployment's* measured
 * per-write cost, times two for headroom — {@link deploymentCeilingMs}. The in-process ceiling is not that number (there are
 * no network writes in it) and this module does not pretend otherwise; the earlier version derived 25 ms from the *estimated*
 * 6–10 writes, which contradicted its own measurement (round 2, P1-2).
 */

/** One transition of the representative sequence. */
export interface ShadowSequenceStep {
  event: string;
  params: Record<string, unknown>;
}

/**
 * A **representative commerce transition sequence**: the cart's own lifecycle, in the order commerce drives it.
 *
 * Chosen because it is the *money* path (RFC-001 §6's concern is checkout latency), it crosses the guarded transition
 * (`PAYMENT_SUCCEEDED`, whose declared equivalence is `unproven`), and it ends in a terminal state (`refunded`) so each
 * repetition starts a fresh instance and the end state can be asserted.
 */
export const COMMERCE_SHADOW_SEQUENCE: readonly ShadowSequenceStep[] = [
  { event: "checkout_reserving", params: { reservationId: "res-1" } },
  { event: "checkout_started", params: { sessionId: "sess-1" } },
  { event: "PAYMENT_SUCCEEDED", params: { amount: 2500, currency: "CAD" } },
  { event: "REFUND_ORDER", params: { reason: "customer_request" } },
  { event: "REFUND_CONFIRMED", params: { refundRef: "re_1" } },
];

/** The state the sequence must end in — asserted per repetition (round 2, P2: the sequence's outcome was never checked). */
export const COMMERCE_SHADOW_TERMINAL_STATE = "refunded";

/** The context each cart instance starts from: the cart's own shape, with the amount the guard will compare against. */
export const COMMERCE_SHADOW_CONTEXT: Record<string, unknown> = {
  ownerUserId: "user-l30",
  checkoutAmount: 2500,
  checkoutCurrency: "CAD",
};

/**
 * The input each edge gets in the sweep: the cart's checkout shape (so the guard passes when it can) plus a marker that makes
 * every edge's context change visible to the engine's "nothing moved" rule — a self-edge with no params is the one case the
 * engine refuses (RFC-006 §2.2 #10) and the sweep wants the declaration's behaviour, not that quirk, except where the row
 * itself declares no context change.
 */
export interface ShadowEdgeInput {
  context: Record<string, unknown>;
  params: Record<string, unknown>;
}

export function commerceEdgeInput(state: string, event: string): ShadowEdgeInput {
  return {
    context: { ...COMMERCE_SHADOW_CONTEXT },
    params: {
      amount: 2500,
      currency: "CAD",
      // A marker so an unguarded self-edge still changes the context (the engine treats "nothing changed" as a rejection).
      marker: `${state}:${event}`,
    },
  };
}

export interface ShadowMeasureBudget {
  /** Hard ceiling on unexplained disagreements and shadow failures. RFC §7 step 4 says **0**. */
  maxMismatches: number;
  /**
   * Machine-relative latency gate: `p95(shadow) / p95(live)`.
   *
   * Measured 22–26× on the reference class; the ceiling keeps ~4× headroom so a slower host moves both figures together. This
   * is the gate that travels between machines.
   */
  maxLatencyRatio: number;
  /**
   * Absolute p95 sanity ceiling, not the gate's basis: **≥2× the worst p95 observed** on the reference class (31.3 ms has
   * been seen on a clean machine under load) so a pathological host still fails rather than silently passing on a ratio.
   */
  maxP95LatencyMs: number;
  /** Rows + events written per shadowed transition (`run rows + timeline events`). */
  maxWritesPerTransition: number;
  /** The sweep must have driven at least this many transitions — a run of zero must not be a pass. */
  minTransitions: number;
  /** Every enumerated `(state, event)` edge must have been driven. */
  requireFullEdgeCoverage: boolean;
  /** The live path may refuse no transition of the sweep or the sequence (a refusal here is a fixture error, not traffic). */
  maxLiveRejections: number;
}

export const SHADOW_MEASURE_BUDGET: ShadowMeasureBudget = {
  maxMismatches: 0,
  maxLatencyRatio: 120,
  maxP95LatencyMs: 70,
  // The measured shape of one translated cart transition: 1 run row + 1 claim + ~4.6 saves + ~8.2 timeline events = 14.8,
  // with one write of headroom. **Not** RFC-006 §4 D6's 6–10 estimate (the measurement corrected it).
  maxWritesPerTransition: 16,
  minTransitions: 1,
  requireFullEdgeCoverage: true,
  maxLiveRejections: 0,
};

/**
 * A deployment's p95 ceiling, from that deployment's own measured write cost.
 *
 * `2 × writesPerTransition × measuredWriteCostMs`: two for headroom, the same 14.8 writes the in-process harness measures, and
 * the per-write cost the operator measures on the target deployment (a single `insert` round-trip; ~0.3–3 ms on a local
 * Postgres, more across an availability zone). This is the arithmetic the docs cite — it lives here so there is one place to
 * change it, and it is a **function of a measurement**, never a constant this lane invented.
 *
 * **If the deployment cannot measure a write cost, it cannot pass this gate** — which is the honest answer: the cutover's
 * cost is writes, and an unmeasured write cost is an unmeasured migration.
 */
export function deploymentCeilingMs(
  measuredWriteCostMs: number,
  writesPerTransition: number = 14.8,
): number {
  if (!Number.isFinite(measuredWriteCostMs) || measuredWriteCostMs <= 0) {
    throw new RangeError(
      `measuredWriteCostMs must be a positive number; got ${measuredWriteCostMs} (the deployment ceiling is undefined without it)`,
    );
  }
  return Math.ceil(2 * writesPerTransition * measuredWriteCostMs);
}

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
  "purgeShadowRuns",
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
  createEngine: (
    shadow: TransitionShadow,
  ) => Pick<MachineEngine, "start" | "transition" | "getInstance">;
  /**
   * Seed an instance **in an arbitrary state** — the edge sweep needs states no legal path reaches (an unhandled-event row is
   * only reachable by seeding it). The caller owns the machine storage; this is one insert.
   */
  seedInstance: (
    machine: string,
    state: string,
    context: Record<string, unknown>,
  ) => Promise<{ id: string }>;
  /** The machine definitions whose edges are enumerated (`machineTable`). */
  machines: readonly MachineDefinition[];
  /** How the `(state, event)` edge's input is built. Default `commerceEdgeInput`. */
  inputFor?: (machine: string, state: string, event: string) => ShadowEdgeInput;
  budget?: ShadowMeasureBudget;
  /** How many times the edge sweep and the money path are driven. Must be a positive integer. Default 20. */
  repetitions?: number;
  sequenceMachine?: string;
  sequence?: readonly ShadowSequenceStep[];
  sequenceContext?: Record<string, unknown>;
  /** The state the sequence must end in. Default `refunded`. */
  sequenceTerminalState?: string;
  /**
   * Wait for each comparison before driving the next transition (default `true`).
   *
   * This is the difference between two honest numbers, and the gate is the first one: **the cost a cutover adds to one
   * request**, measured with one shadow in flight. With `false`, the harness drives everything and flushes at the end, so up
   * to the shadow's in-flight cap of workflow runs share the event loop; that figure is the *contended* cost of a detached
   * shadow and is the reason the shadow must not be awaited on the request path. Both are reported; only the single-flight
   * one is gated.
   */
  settleEachTransition?: boolean;
}

export interface Percentiles {
  p50: number;
  p95: number;
  max: number;
}

export interface ShadowCoverage {
  /** `(machine, state, event)` edges the definitions declare. */
  enumerated: number;
  /** Edges the sweep actually drove. */
  exercised: number;
  /** Whole-estate coverage: equal counts. */
  complete: boolean;
  /** An edge that was enumerated but not driven — a gap an operator must see by name. */
  missing: string[];
}

export interface ShadowMeasureSummary {
  /** How many live transitions the harness drove (edge sweep + money path). */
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
  /** `p95(shadow) / p95(live)` — the machine-relative gate. `null` when the live p95 is 0 (too fast to divide by). */
  latencyRatio: number | null;
  writes: ShadowWriteCounts & {
    /** `run rows + timeline events` per transition: the number RFC-001 §6 asks for. */
    perTransition: number;
    total: number;
  };
  /** Distinct occurrence identities seen: one per transition, no repeats. */
  distinctOccurrences: number;
  coverage: ShadowCoverage;
  /** Live transitions the engine refused. A refusal here is a broken fixture, not traffic, so the gate is 0. */
  liveRejections: number;
  /** The money path's final state per repetition, so "it really completed" is in the summary. */
  sequenceTerminalStates: Record<string, number>;
  /** The verdict classes present, so a reader sees `known:self_transition 3` rather than only a zero mismatch count. */
  classes: Record<string, number>;
  budget: ShadowMeasureBudget;
  gates: {
    mismatchesZero: boolean;
    latencyRatioWithin: boolean;
    latencyAbsoluteWithin: boolean;
    writesWithinBudget: boolean;
    occurrenceOnePerTransition: boolean;
    coverageComplete: boolean;
    liveRejectionsWithin: boolean;
    transitionsPositive: boolean;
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

/** The machine-relative ratio, or `null` when the live side is too fast to divide by. */
export function latencyRatio(shadow: Percentiles, live: Percentiles): number | null {
  if (live.p95 <= 0) return null;
  return round(shadow.p95 / live.p95);
}

type Judgeable = Pick<
  ShadowMeasureSummary,
  | "transitions"
  | "shadowRuns"
  | "counters"
  | "shadowLatencyMs"
  | "liveLatencyMs"
  | "writes"
  | "distinctOccurrences"
  | "coverage"
  | "liveRejections"
  | "budget"
>;

/** Judge a measured summary against the budget. Pure, so the script, the test and the docs read the same gate. */
export function evaluateShadowBudget(summary: Judgeable): {
  gates: ShadowMeasureSummary["gates"];
  problems: string[];
  latencyRatio: number | null;
} {
  const problems: string[] = [];
  const ratio = latencyRatio(summary.shadowLatencyMs, summary.liveLatencyMs);
  const mismatchesZero = summary.counters.notAgreeing === 0;
  if (!mismatchesZero) {
    problems.push(
      `${summary.counters.notAgreeing} transition(s) did not agree (${summary.counters.mismatch} mismatch, ${summary.counters.shadowFailure} shadow failure)`,
    );
  }
  const latencyRatioWithin = ratio === null || ratio <= summary.budget.maxLatencyRatio;
  if (!latencyRatioWithin) {
    problems.push(
      `shadow/live p95 ratio ${ratio} exceeds ${summary.budget.maxLatencyRatio} (shadow p95 ${summary.shadowLatencyMs.p95} ms, live p95 ${summary.liveLatencyMs.p95} ms)`,
    );
  }
  const latencyAbsoluteWithin = summary.shadowLatencyMs.p95 <= summary.budget.maxP95LatencyMs;
  if (!latencyAbsoluteWithin) {
    problems.push(
      `p95 ${summary.shadowLatencyMs.p95} ms exceeds the absolute ceiling of ${summary.budget.maxP95LatencyMs} ms (the ratio gate is the portable one; this bound catches a pathological host)`,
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
  const coverageComplete = !summary.budget.requireFullEdgeCoverage || summary.coverage.complete;
  if (!coverageComplete) {
    problems.push(
      `coverage: ${summary.coverage.exercised}/${summary.coverage.enumerated} edges (missing: ${summary.coverage.missing.join(", ") || "none"})`,
    );
  }
  const liveRejectionsWithin = summary.liveRejections <= summary.budget.maxLiveRejections;
  if (!liveRejectionsWithin) {
    problems.push(
      `${summary.liveRejections} live transition(s) were refused; the sweep or the sequence fixture is wrong, not the traffic`,
    );
  }
  const transitionsPositive = summary.transitions >= summary.budget.minTransitions;
  if (!transitionsPositive) {
    problems.push(
      `${summary.transitions} transition(s) driven; a run must drive at least ${summary.budget.minTransitions} to mean anything`,
    );
  }
  const gates = {
    mismatchesZero,
    latencyRatioWithin,
    latencyAbsoluteWithin,
    writesWithinBudget,
    occurrenceOnePerTransition,
    coverageComplete,
    liveRejectionsWithin,
    transitionsPositive,
    ok:
      mismatchesZero &&
      latencyRatioWithin &&
      latencyAbsoluteWithin &&
      writesWithinBudget &&
      occurrenceOnePerTransition &&
      coverageComplete &&
      liveRejectionsWithin &&
      transitionsPositive,
  };
  return { gates, problems, latencyRatio: ratio };
}

/**
 * Drive the edge sweep and the money path through the live engine with the shadow attached, then summarise.
 *
 * The order is the point: the shadow is created first, the engine is built **with** it, every transition is driven through the
 * engine (so the shadow is exercised by the live path and nothing else), then `flush()` waits for the detached comparisons
 * before anything is counted.
 */
export async function measureMachineShadow(deps: ShadowMeasureDeps): Promise<ShadowMeasureSummary> {
  const budget = deps.budget ?? SHADOW_MEASURE_BUDGET;
  const repetitions = deps.repetitions ?? 20;
  if (!Number.isInteger(repetitions) || repetitions < 1) {
    // A gate that `SHADOW_REPETITIONS=0` (or `NaN`) could satisfy is not a gate (round 2, P2): reject at the boundary.
    throw new RangeError(
      `repetitions must be a positive integer; got ${repetitions} (a zero-transition run cannot pass a budget)`,
    );
  }
  const sequence = deps.sequence ?? COMMERCE_SHADOW_SEQUENCE;
  const sequenceMachine = deps.sequenceMachine ?? "cart";
  const sequenceContext = deps.sequenceContext ?? COMMERCE_SHADOW_CONTEXT;
  const terminalState = deps.sequenceTerminalState ?? COMMERCE_SHADOW_TERMINAL_STATE;
  const inputFor = deps.inputFor ?? ((_machine, state, event) => commerceEdgeInput(state, event));

  const counting = countStoreWrites(deps.store);
  const recorder = createShadowRecorder({ keep: repetitions * 200 + 100 });
  const computer = createDocumentTransitionComputer({
    store: counting.store,
    resolver: deps.resolver,
  });
  const shadow = createTransitionShadow({ computer, recorder });
  const engine = deps.createEngine(shadow);

  const settleEach = deps.settleEachTransition ?? true;
  let transitions = 0;
  let liveRejections = 0;
  const terminalStates: Record<string, number> = {};
  const flushProblems: string[] = [];

  /**
   * Bounded quiescence. A comparison that never settles is a **problem** to report, not a hang: the in-flight slot is held
   * until the underlying work settles (so the cap bounds work), which would otherwise make a stuck shadow hang the harness.
   */
  const flushShadow = async (): Promise<void> => {
    const flushed = await shadow.flush({ timeoutMs: 60_000 });
    if (!flushed.settled) {
      flushProblems.push(`flush timed out with ${flushed.pending} comparison(s) still in flight`);
    }
  };

  const drive = async (instanceId: string, event: string, params: Record<string, unknown>) => {
    try {
      await engine.transition(deps.orgId, instanceId, event, params);
    } catch (cause) {
      // Counted and gated (a refusal here means the fixture asked for a transition the definition forbids).
      noteSwallowed("workflows.shadow-measure.live-rejection", cause);
      liveRejections += 1;
    }
    transitions += 1;
    if (settleEach) await flushShadow();
  };

  // Phase 1 — every declared `(state, event)` edge, on an instance seeded in its source state.
  const edges: { machine: string; state: string; event: string }[] = [];
  for (const machine of deps.machines) {
    for (const row of machineTable(machine).transitions) {
      edges.push({ machine: machine.name, state: row.state, event: row.event });
    }
  }
  const exercised = new Set<string>();
  for (let repetition = 0; repetition < repetitions; repetition += 1) {
    for (const edge of edges) {
      const input = inputFor(edge.machine, edge.state, edge.event);
      const instance = await deps.seedInstance(edge.machine, edge.state, input.context);
      await drive(instance.id, edge.event, input.params);
      exercised.add(`${edge.machine}\u0000${edge.state}\u0000${edge.event}`);
    }
  }

  // Phase 2 — the money path, end to end, with its terminal state asserted per repetition.
  for (let repetition = 0; repetition < repetitions; repetition += 1) {
    const instance = await engine.start(deps.orgId, sequenceMachine, { ...sequenceContext });
    for (const step of sequence) {
      await drive(instance.id, step.event, { ...step.params });
    }
    const final = await engine.getInstance(deps.orgId, instance.id);
    const state = final?.currentState ?? "unknown";
    terminalStates[state] = (terminalStates[state] ?? 0) + 1;
  }

  await flushShadow();

  const observations = shadow.observations();
  const counters = shadow.counters();
  const writeCounts = counting.counts();
  const eventWrites = writeCounts.appendEvent;
  const rowWrites = writeCounts.createRun + writeCounts.claimRun + writeCounts.saveRun;
  const total = eventWrites + rowWrites + writeCounts.other;
  const occurrences = new Set(observations.map((observation) => observation.occurrenceKey));
  const shadowLatencyMs = percentiles(observations.map((observation) => observation.durationMs));
  const liveLatencyMs = percentiles(observations.map((observation) => observation.liveDurationMs));
  const missing = edges
    .map((edge) => `${edge.machine}/${edge.state}/${edge.event}`)
    .filter((id) => !exercised.has(id.replace(/\//g, "\u0000")));

  const summary: ShadowMeasureSummary = {
    transitions,
    mode: settleEach ? "single-flight" : "contended",
    observations: observations.length,
    // The run count is read from the counter, not from the store's list: a run the store cannot list would otherwise make
    // the occurrence gate vacuous.
    shadowRuns: writeCounts.createRun,
    counters,
    shadowLatencyMs,
    liveLatencyMs,
    latencyRatio: latencyRatio(shadowLatencyMs, liveLatencyMs),
    writes: {
      ...writeCounts,
      total,
      perTransition: transitions === 0 ? 0 : round(total / transitions),
    },
    distinctOccurrences: occurrences.size,
    coverage: {
      enumerated: edges.length,
      exercised: exercised.size,
      complete: edges.length > 0 && exercised.size === edges.length,
      missing,
    },
    liveRejections,
    sequenceTerminalStates: terminalStates,
    classes: mismatchClasses(observations),
    budget,
    gates: {
      mismatchesZero: false,
      latencyRatioWithin: false,
      latencyAbsoluteWithin: false,
      writesWithinBudget: false,
      occurrenceOnePerTransition: false,
      coverageComplete: false,
      liveRejectionsWithin: false,
      transitionsPositive: false,
      ok: false,
    },
    problems: [],
  };
  const judged = evaluateShadowBudget(summary);
  summary.gates = judged.gates;
  summary.problems = judged.problems;
  // A comparison that never settled is a hole in the evidence, so it fails the gate rather than being a note.
  for (const problem of flushProblems) summary.problems.push(problem);
  if (flushProblems.length > 0) summary.gates.ok = false;
  if (terminalStates[terminalState] !== repetitions) {
    summary.problems.push(
      `the money path ended ${JSON.stringify(terminalStates)} instead of ${repetitions}× ${terminalState}`,
    );
    summary.gates.ok = false;
  }
  return summary;
}

/** The measurement as the text a ledger and an operator read: the numbers first, then the gate, then the decomposition. */
export function formatShadowMeasure(summary: ShadowMeasureSummary): string {
  const verdict = summary.gates.ok ? "BUDGET OK" : "BUDGET FAILED";
  const ratio = summary.latencyRatio === null ? "n/a" : `${summary.latencyRatio}×`;
  const terminal = Object.entries(summary.sequenceTerminalStates)
    .map(([state, count]) => `${state} ${count}`)
    .join(" · ");
  const lines = [
    `Machine→workflow shadow measurement — ${verdict} (${summary.mode})`,
    `  transitions ${summary.transitions} · observations ${summary.observations} · shadow runs ${summary.shadowRuns} · distinct occurrences ${summary.distinctOccurrences}`,
    `  coverage ${summary.coverage.exercised}/${summary.coverage.enumerated} edges${summary.coverage.complete ? "" : ` (MISSING: ${summary.coverage.missing.join(", ")})`} · live rejections ${summary.liveRejections} · terminal states ${terminal || "none"}`,
    `  shadow latency p50 ${summary.shadowLatencyMs.p50} ms · p95 ${summary.shadowLatencyMs.p95} ms · max ${summary.shadowLatencyMs.max} ms`,
    `  live latency   p50 ${summary.liveLatencyMs.p50} ms · p95 ${summary.liveLatencyMs.p95} ms · max ${summary.liveLatencyMs.max} ms`,
    `  latency ratio p95 ${ratio} (ceiling ${summary.budget.maxLatencyRatio}×) · absolute ceiling ${summary.budget.maxP95LatencyMs} ms`,
    `  write amplification ${summary.writes.perTransition} rows+events per transition (budget ${summary.budget.maxWritesPerTransition}): ${summary.writes.total} total = ${summary.writes.createRun} createRun + ${summary.writes.claimRun} claim + ${summary.writes.saveRun} saveRun + ${summary.writes.appendEvent} events + ${summary.writes.other} other`,
    `  agreement ${summary.counters.agreement} · known difference ${summary.counters.knownDifference} · mismatch ${summary.counters.mismatch} · shadow failure ${summary.counters.shadowFailure} · dropped ${summary.counters.dropped}`,
    `  classes: ${
      Object.entries(summary.classes)
        .map(([name, count]) => `${name} ${count}`)
        .join(" · ") || "none"
    }`,
    `  gates: mismatch 0 ${summary.gates.mismatchesZero ? "OK" : "FAILED"} · ratio ≤ ${summary.budget.maxLatencyRatio}× ${summary.gates.latencyRatioWithin ? "OK" : "FAILED"} · p95 ≤ ${summary.budget.maxP95LatencyMs} ms ${summary.gates.latencyAbsoluteWithin ? "OK" : "FAILED"} · writes ≤ ${summary.budget.maxWritesPerTransition} ${summary.gates.writesWithinBudget ? "OK" : "FAILED"} · one run per occurrence ${summary.gates.occurrenceOnePerTransition ? "OK" : "FAILED"} · coverage ${summary.gates.coverageComplete ? "OK" : "FAILED"} · live refusals ${summary.gates.liveRejectionsWithin ? "OK" : "FAILED"}`,
    `  this is an in-process measurement, not RFC-001 §6's deployment load harness; the deployment ceiling is 2 × 14.8 × its measured write cost (${deploymentCeilingMs(1)} ms at 1 ms/write)`,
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
