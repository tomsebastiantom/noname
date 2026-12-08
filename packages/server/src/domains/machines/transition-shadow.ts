import { machineShadowDuration, machineShadowObservations } from "../../kernel/runtime/metrics";
import { noteSwallowed } from "../../platform/swallowed";
import type { ComputedTransition, TransitionComputer, TransitionInput } from "./transition-port";

/**
 * The **transition shadow** — RFC-WORKFLOW-006 §7 step 4 (L30), the strangler-fig *parallel run*.
 *
 * Every live transition is computed twice: once by the computer production runs (today XState, via
 * `xstateTransitionComputer`) and once by the computer the cutover will run (the document computer, `L31`). The two
 * answers are compared and the disagreement is counted — **and nothing else happens**. That "nothing else" is the whole
 * design, because a shadow that can influence the live path is a dual write with extra steps, and RFC-006 §4 D6 rejects
 * dual write on the operating contract's own terms.
 *
 * ### What isolation means here, precisely
 *
 * 1. **Never awaited.** {@link TransitionShadow.observe} starts the comparison and returns; the caller's transition
 *    outcome, commit and projection happen without it. There is no code path in which a slow or broken shadow delays or
 *    fails a live transition.
 * 2. **Never throws.** The detached computation is wrapped, so a shadow failure is an observation (`shadow_failure`),
 *    not an unhandled rejection.
 * 3. **Never writes what the live path owns.** The shadow's computer is a different implementation, wired by composition;
 *    the document computer executes a workflow run and **publishes nothing, sends nothing, exports nothing** (its runners
 *    are given an empty port set — see `document-computer.ts`). This module never touches the machine storage.
 * 4. **Bounded.** A cap on in-flight comparisons (and a per-comparison timeout) means a shadow that falls behind drops
 *    work and says so (`dropped`/`timeout`) instead of growing memory until the process dies.
 *
 * ### What it records
 *
 * Per transition: the verdict (`agreement` / `mismatch` / `shadow_failure`), the **mismatch class**
 * (`state`, `context`, `rejection` — the three things that can differ), how long the shadow took, and the same
 * occurrence identity the orchestrator handed the computer (`"<instanceId>:<revision>"`), so "which occurrence is this
 * observation" is answerable and two observations can never be conflated. {@link formatShadowCounters} and the
 * measurement harness (`domains/workflows/shadow-measure.ts`) read these.
 *
 * ### Why the live duration is measured by the caller
 *
 * The orchestrator already has the definition and the state in hand; timing the live compute there is one `performance.now()`
 * pair and keeps this module free of "how the live computer works". The paired durations are what make the measurement
 * meaningful: the shadow's p95 is the *added* cost a cutover would carry, beside the cost the XState computer already has.
 */

/** What can disagree. `rejection` covers "one side refused and the other did not" as well as rejected-vs-failed. */
export type ShadowMismatchClass = "state" | "context" | "rejection";

/**
 * A disagreement the migration has **already explained** — counted, never silently dropped.
 *
 * The one class today is RFC-006 §2.2 #10: the engine reports a self-transition whose params change nothing as a
 * *rejection*, while the document takes the declared edge and reports a successful run. That is engine write-path behaviour,
 * not definition semantics, and the translator already reports it (`self_transition_written_as_success`). Treating it as a
 * mismatch would make "mismatch 0" a gate no real cart can pass (`addToCart` with no params is exactly this shape); treating
 * it as silence would hide it. So it is a third verdict: visible in the counters, not counted against the cutover.
 *
 * **It is gated on the cause, not the shape** (round 2, P1-7). The engine emits one sentence for all three refusals, so
 * "rejected + the document moved to the previous state" also describes a **guard divergence on a self-edge** — a real change
 * the cutover would make. The comparison therefore requires `cause === "self_transition"` from the live computer, which is a
 * field of the rejection (`RejectionCause` in `transition-port.ts`) rather than a re-derivation from the answer's shape.
 */
export type ShadowKnownDifference = "self_transition";

/** The verdict for one shadowed transition. */
export type ShadowOutcome = "agreement" | "known_difference" | "mismatch" | "shadow_failure";

/** Why a shadow could not compute — named rather than a bare error count, because each one has a different fix. */
export type ShadowFailureKind = "no_document" | "timeout" | "error" | "dropped";

export interface ShadowObservation {
  /** `"<instanceId>:<revision>"` — the occurrence this observation is about (RFC-006 §6). */
  occurrenceKey: string;
  orgId: string;
  instanceId: string;
  event: string;
  outcome: ShadowOutcome;
  /** Empty for `agreement`/`known_difference` and `shadow_failure`; one or more classes for a `mismatch`. */
  mismatches: readonly ShadowMismatchClass[];
  /** Set only for `known_difference`. */
  knownDifference?: ShadowKnownDifference;
  liveStatus: ComputedTransition["status"];
  /** The shadow's status, or `error` when it threw and `dropped` when the cap refused it. */
  shadowStatus: ComputedTransition["status"] | "error" | "dropped" | "timeout";
  /** The shadow's own wall-clock cost. This is the number the cutover's latency budget is argued from. */
  durationMs: number;
  /** The live computer's cost for the same transition, so the two are comparable. */
  liveDurationMs: number;
  /** One sentence for a `shadow_failure`. */
  failure?: { kind: ShadowFailureKind; message: string };
}

/** The running totals an operator (and the measurement harness) reads. */
export interface ShadowCounters {
  /** Comparisons that had a live result to compare against (`agreement + knownDifference + mismatch`). */
  compared: number;
  agreement: number;
  /** Explained disagreements — visible, outside the gate. */
  knownDifference: number;
  mismatch: number;
  shadowFailure: number;
  /** Shadowed transitions skipped because the in-flight cap was reached. Counted separately from `shadowFailure`. */
  dropped: number;
  /** `mismatch + shadowFailure`: every transition the cutover gate would fail on. */
  notAgreeing: number;
}

export interface TransitionShadowRecorder {
  record(observation: ShadowObservation): void;
  counters(): ShadowCounters;
  observations(): readonly ShadowObservation[];
}

/**
 * The default recorder: counters that keep counting, and a **bounded** ring of recent observations.
 *
 * A production process shadowing every commerce transition must not accumulate one object per transition for the life of
 * the deployment; the counters are the durable answer and the ring is the recent-evidence answer (the measurement harness
 * reads it). The bound is a parameter so the harness can keep every observation it generates.
 */
export function createShadowRecorder(options: { keep?: number } = {}): TransitionShadowRecorder {
  const keep = options.keep ?? 500;
  const counters: ShadowCounters = {
    compared: 0,
    agreement: 0,
    knownDifference: 0,
    mismatch: 0,
    shadowFailure: 0,
    dropped: 0,
    notAgreeing: 0,
  };
  const recent: ShadowObservation[] = [];
  return {
    record(observation) {
      if (observation.outcome === "agreement") {
        counters.compared += 1;
        counters.agreement += 1;
      } else if (observation.outcome === "known_difference") {
        counters.compared += 1;
        counters.knownDifference += 1;
      } else if (observation.outcome === "mismatch") {
        counters.compared += 1;
        counters.mismatch += 1;
        counters.notAgreeing += 1;
      } else {
        // Every shadow failure fails the gate, **including** a drop: a transition the shadow did not compare is a hole in
        // the evidence, and counting it only as `dropped` would let a saturated shadow read as a clean window.
        counters.shadowFailure += 1;
        counters.notAgreeing += 1;
        if (observation.failure?.kind === "dropped") counters.dropped += 1;
      }
      recent.push(observation);
      // Bounded: drop the oldest, keeping `keep` observations. `splice` on one element is O(n) but this runs once per
      // transition at most, and it is the memory bound that matters.
      if (recent.length > keep) recent.splice(0, recent.length - keep);
    },
    counters() {
      return { ...counters };
    },
    observations() {
      return [...recent];
    },
  };
}

export interface TransitionShadowOptions {
  /** The computer to shadow **with** — the cutover's computer (`document-computer.ts`), not the live one. */
  computer: TransitionComputer;
  recorder?: TransitionShadowRecorder;
  /** Comparisons allowed to run at once. A full cap drops the transition and counts it. Default 32. */
  maxInFlight?: number;
  /** A comparison that takes longer is abandoned and counted as `timeout`. Default 2000 ms. */
  timeoutMs?: number;
  /** Clock, injected so the harness can be deterministic. Defaults to `performance.now`. */
  clock?: () => number;
}

export interface TransitionShadow {
  /** Compare one transition. **Synchronous and non-blocking**: the live path never waits for it. */
  observe(input: TransitionInput, live: ComputedTransition, liveDurationMs: number): void;
  /**
   * Wait for in-flight comparisons — the harness's and a test's quiescence point.
   *
   * **Bounded**, and that is deliberate: with the in-flight slot held until the underlying work settles (the fix that makes
   * the cap bound real work rather than verdicts), an abandoned computation that never settles would make an unbounded
   * `flush` hang forever. It waits at most `timeoutMs` and then answers `{settled: false, pending}` — the caller decides
   * whether an unsettled shadow is a failure (the harness treats it as one) or something to log.
   */
  flush(options?: { timeoutMs?: number }): Promise<{ settled: boolean; pending: number }>;
  counters(): ShadowCounters;
  observations(): readonly ShadowObservation[];
}

export interface ShadowComparison {
  verdict: "agreement" | "known_difference" | "mismatch";
  classes: ShadowMismatchClass[];
  knownDifference?: ShadowKnownDifference;
}

/**
 * The comparison, as a pure function.
 *
 * The classes are the three things that can differ, and they are deliberately coarse:
 *
 * - `rejection` — the two sides disagree about *what kind of answer* this transition has (one moved, one refused; one
 *   refused, one could not decide). This is the dangerous class: it means the migration would change outcomes.
 * - `state` — both moved, to different states.
 * - `context` — both moved to the same state, with different merged context.
 *
 * A rejected-vs-rejected pair is an **agreement** even though the two sentences are produced by different code: the
 * rejection class is what the caller branches on (a `ValidationError`), and RFC-006 §D3 requires the sentence, not the
 * identity of its producer. Likewise failed-vs-failed: both sides could not decide.
 *
 * The one **explained** disagreement is checked before the classes, and only when the live computer says *why* it refused.
 * The engine refuses three things with one sentence (`transition-port.ts` `RejectionCause`): an unhandled event, a failed
 * guard, and a self-transition that changed nothing. Only the last is the recorded quirk (RFC-006 §2.2 #10); a guard refusal
 * whose document takes the self-edge is a real divergence and must be counted as one.
 */
export function compareTransition(
  live: ComputedTransition,
  shadow: ComputedTransition,
  before: { state: string; context: Record<string, unknown> },
): ShadowComparison {
  // RFC-006 §2.2 #10, the recorded engine quirk: nothing moved and nothing changed **and the engine says that is why**.
  if (
    live.status === "rejected" &&
    live.cause === "self_transition" &&
    shadow.status === "transitioned" &&
    shadow.toState === before.state &&
    sameContext(shadow.context, before.context)
  ) {
    return { verdict: "known_difference", classes: [], knownDifference: "self_transition" };
  }
  // Written as two positive arms so the union narrows: both moved (compare state, then context), or both refused/could
  // not decide (same class, whatever the wording).
  if (live.status === "transitioned" && shadow.status === "transitioned") {
    if (live.toState !== shadow.toState) return { verdict: "mismatch", classes: ["state"] };
    return sameContext(live.context, shadow.context)
      ? { verdict: "agreement", classes: [] }
      : { verdict: "mismatch", classes: ["context"] };
  }
  if (live.status === shadow.status) return { verdict: "agreement", classes: [] };
  return { verdict: "mismatch", classes: ["rejection"] };
}

function sameContext(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  return stableJson(left) === stableJson(right);
}

/**
 * Key-order-independent JSON, so a shadow that merges the same fields in a different order is not a mismatch.
 *
 * `JSON.stringify` compares key insertion order, and the two computers build their objects independently (the engine
 * spreads `{...context, ...params}`, the document's `$merge` does the same but through JSONata). A mismatch class that
 * fired on key order would be noise an operator learns to ignore — the exact failure mode the shadow exists to avoid.
 */
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(",")}}`;
}

/**
 * Build the shadow. Absent configuration is absent behaviour: composition either passes this to
 * `createMachineEngine(..., { shadow })` or it does not, and the live path is identical either way.
 */
export function createTransitionShadow(options: TransitionShadowOptions): TransitionShadow {
  const recorder = options.recorder ?? createShadowRecorder();
  const maxInFlight = options.maxInFlight ?? 32;
  const timeoutMs = options.timeoutMs ?? 2_000;
  const clock = options.clock ?? (() => performance.now());
  const pending = new Set<Promise<void>>();

  function record(observation: ShadowObservation): void {
    recorder.record(observation);
    machineShadowObservations.inc({
      outcome: observation.outcome,
      class:
        observation.mismatches.join("+") ||
        observation.knownDifference ||
        observation.failure?.kind ||
        "none",
    });
    machineShadowDuration.observe({ outcome: observation.outcome }, observation.durationMs / 1_000);
  }

  function base(input: TransitionInput, live: ComputedTransition, liveDurationMs: number) {
    return {
      occurrenceKey: input.occurrenceKey,
      orgId: input.orgId,
      instanceId: input.instanceId,
      event: input.event,
      liveStatus: live.status,
      liveDurationMs,
    } as const;
  }

  function track(work: Promise<void>): void {
    const tracked = work
      .catch((error: unknown) => {
        // Unreachable by construction (the work body catches), kept so a future edit cannot turn a shadow bug into an
        // unhandled rejection that crashes the process.
        console.error("[machines] machine shadow comparison failed unexpectedly", error);
      })
      .finally(() => {
        pending.delete(tracked);
      });
    pending.add(tracked);
  }

  return {
    observe(input, live, liveDurationMs) {
      if (pending.size >= maxInFlight) {
        // Dropping is the honest failure mode: the alternative is an unbounded queue of workflow runs behind a request,
        // which is how a shadow becomes an outage. It is counted, so a window with drops is not read as a clean window.
        record({
          ...base(input, live, liveDurationMs),
          outcome: "shadow_failure",
          mismatches: [],
          shadowStatus: "dropped",
          durationMs: 0,
          failure: {
            kind: "dropped",
            message: `shadow in-flight cap of ${maxInFlight} reached; this transition was not compared`,
          },
        });
        return;
      }

      track(
        (async () => {
          const started = clock();
          let timer: ReturnType<typeof setTimeout> | undefined;
          // The **underlying** computation is awaited separately from the verdict race. A timed-out comparison that was
          // abandoned while still running would free its in-flight slot and let the next transition start, so the cap would
          // bound verdicts instead of work and a slow computer could pile up unbounded runs (round 2, P2). Keeping the slot
          // until the work settles is what makes `maxInFlight` a real bound; the abort is cooperative only because the
          // document computer's runner has no signal to give.
          const underlying = Promise.resolve().then(() => options.computer.compute(input));
          try {
            const shadowed = await Promise.race([
              underlying.then((value) => ({ kind: "value" as const, value })),
              new Promise<{ kind: "timeout" }>((resolve) => {
                timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
              }),
            ]);
            const durationMs = clock() - started;
            if (shadowed.kind === "timeout") {
              record({
                ...base(input, live, liveDurationMs),
                outcome: "shadow_failure",
                mismatches: [],
                shadowStatus: "timeout",
                durationMs,
                failure: {
                  kind: "timeout",
                  message: `shadow computation exceeded ${timeoutMs} ms; the live transition was not affected`,
                },
              });
              // Still inside the slot: a timed-out run is a run, and the cap must account for it.
              try {
                await underlying;
              } catch (cause) {
                // The comparison already recorded the timeout; the abandoned work settling later is counted, not lost.
                noteSwallowed("machines.transition-shadow.settle", cause);
              }
              return;
            }
            const comparison = compareTransition(live, shadowed.value, {
              state: input.currentState,
              context: input.context,
            });
            record({
              ...base(input, live, liveDurationMs),
              outcome: comparison.verdict,
              mismatches: comparison.classes,
              ...(comparison.knownDifference
                ? { knownDifference: comparison.knownDifference }
                : {}),
              shadowStatus: shadowed.value.status,
              durationMs,
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            // Structural, not prose: the document computer's "no published document" error carries its class name, so a
            // reworded message cannot reclassify the failure (and no `instanceof` reach is possible — the computer lives in
            // another domain and this module must not import it).
            const isNoDocument =
              error instanceof Error && error.name === "NoTranslatedDocumentError";
            record({
              ...base(input, live, liveDurationMs),
              outcome: "shadow_failure",
              mismatches: [],
              shadowStatus: "error",
              durationMs: clock() - started,
              failure: { kind: isNoDocument ? "no_document" : "error", message },
            });
          } finally {
            if (timer) clearTimeout(timer);
          }
        })(),
      );
    },

    async flush(options = {}) {
      const timeoutMs = options.timeoutMs ?? 30_000;
      const deadline = Date.now() + timeoutMs;
      while (pending.size > 0) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return { settled: false, pending: pending.size };
        // `Promise.race` against a short tick, so a comparison that never settles cannot hold this loop past the deadline.
        await Promise.race([
          Promise.all([...pending]),
          new Promise((resolve) => setTimeout(resolve, Math.min(remaining, 50))),
        ]);
      }
      return { settled: true, pending: 0 };
    },

    counters() {
      return recorder.counters();
    },

    observations() {
      return recorder.observations();
    },
  };
}

/** The counters as the line an operator reads (metrics are the live view; this is the human one). */
export function formatShadowCounters(
  counters: ShadowCounters,
  classes: Record<string, number> = {},
): string {
  const breakdown = Object.entries(classes)
    .map(([name, count]) => `${name} ${count}`)
    .join(" · ");
  return (
    `shadow: ${counters.compared} compared · ${counters.agreement} agreement · ` +
    `${counters.knownDifference} known difference · ${counters.mismatch} mismatch · ` +
    `${counters.shadowFailure} shadow failures (${counters.dropped} dropped) · ` +
    `NOT AGREEING ${counters.notAgreeing}` +
    (breakdown ? ` · classes: ${breakdown}` : "")
  );
}
