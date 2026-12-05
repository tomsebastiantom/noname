import type { GateChange, GatePlan, ReleaseGateKey } from "./change-detection";

/**
 * The release gate's verdict fold (RFC-RELEASE-GATE §5).
 *
 * The gate emits exactly one of three verdicts — `pass`, `block`, `unverified` — and there is no boolean. The two
 * properties this lane exists to guarantee are properties of this fold, not of a caller:
 *
 *  - **a skip is never upgraded to a pass.** A gate that change detection skipped is `skipped`, and `skipped` maps
 *    to `unverified`. There is no ordering of inputs in which a skip contributes to `pass`;
 *  - **a real failure is never downgraded.** A `fail` on a required gate maps to `block`, whatever else is skipped,
 *    unverified or not required.
 *
 * `pass` is therefore only reachable when at least one gate is required and every required gate actually ran and
 * passed. That is §5's definition, made structural: the function takes outcomes, never a verdict, and no caller
 * can supply `pass`.
 */
export type GateOutcomeStatus = "pass" | "fail" | "unverified" | "skipped" | "not_required";

export type GateOutcome = {
  readonly gateKey: ReleaseGateKey;
  readonly status: GateOutcomeStatus;
  readonly reason?: string;
  /** Present for a skipped gate: the key that proves which inputs the skip covers. */
  readonly skipKey?: string;
  readonly failingCheckIds?: readonly string[];
};

export type ReleaseGateDecision = "pass" | "block" | "unverified";

export type ReleaseGateVerdictReason =
  | "verified"
  | "failing_gates"
  | "skipped_gates"
  | "unverified_gates"
  | "no_required_gates";

export type ReleaseGateCounts = {
  /** Gates that ran and passed. The only count that can produce a `pass`. */
  readonly verified: number;
  /** Gates that could not be verified: skipped by change detection or reported unverified. */
  readonly unverified: number;
  readonly failed: number;
  readonly skipped: number;
  /** Gates the release does not feed; excluded from the denominator rather than counted as green. */
  readonly notRequired: number;
};

export type ReleaseGateVerdict = {
  readonly decision: ReleaseGateDecision;
  readonly reason: ReleaseGateVerdictReason;
  readonly counts: ReleaseGateCounts;
  readonly blockedBy: readonly ReleaseGateKey[];
  readonly unverifiedBy: readonly ReleaseGateKey[];
  readonly verifiedBy: readonly ReleaseGateKey[];
};

/** Worst first. Used to collapse two outcomes for one gate, and to pick the verdict. */
const OUTCOME_SEVERITY: Record<GateOutcomeStatus, number> = {
  fail: 4,
  skipped: 3,
  unverified: 2,
  pass: 1,
  not_required: 0,
};

/**
 * One outcome per gate, worst wins.
 *
 * Two outcomes for the same gate are a caller bug, and the safe reading of a bug is the worse one: a `fail`
 * reported next to a `pass` for the same gate must not be averaged into a pass.
 */
function collapse(outcomes: readonly GateOutcome[]): GateOutcome[] {
  const byGate = new Map<ReleaseGateKey, GateOutcome>();
  for (const outcome of outcomes) {
    const previous = byGate.get(outcome.gateKey);
    if (!previous || OUTCOME_SEVERITY[outcome.status] > OUTCOME_SEVERITY[previous.status]) {
      byGate.set(outcome.gateKey, outcome);
    }
  }
  return [...byGate.values()];
}

/**
 * The worse of several outcomes for **one gate**.
 *
 * Exported so a caller that must show one row per gate displays the same outcome the fold used, instead of
 * accidentally reporting the last result it received (`[fail, pass]` is a block, not a pass). It takes the gate key
 * rather than an arbitrary array: "worst of a mixed-gate list" would silently answer with whichever gate happened to
 * collapse first, which is exactly the class of bug this helper exists to remove.
 */
export function worstOutcomeForGate(
  gateKey: ReleaseGateKey,
  outcomes: readonly GateOutcome[],
): GateOutcome | null {
  let worst: GateOutcome | null = null;
  for (const outcome of outcomes) {
    if (outcome.gateKey !== gateKey) continue;
    if (!worst || OUTCOME_SEVERITY[outcome.status] > OUTCOME_SEVERITY[worst.status])
      worst = outcome;
  }
  return worst;
}

export function deriveReleaseDecision(outcomes: readonly GateOutcome[]): ReleaseGateVerdict {
  const collapsed = collapse(outcomes);
  const required = collapsed.filter((outcome) => outcome.status !== "not_required");
  const failed = required.filter((outcome) => outcome.status === "fail");
  const skipped = required.filter((outcome) => outcome.status === "skipped");
  const unverified = required.filter((outcome) => outcome.status === "unverified");
  const verified = required.filter((outcome) => outcome.status === "pass");

  const counts: ReleaseGateCounts = {
    verified: verified.length,
    unverified: skipped.length + unverified.length,
    failed: failed.length,
    skipped: skipped.length,
    notRequired: collapsed.length - required.length,
  };

  const blockedBy = failed.map((outcome) => outcome.gateKey);
  const unverifiedBy = [...skipped, ...unverified].map((outcome) => outcome.gateKey);
  const verifiedBy = verified.map((outcome) => outcome.gateKey);

  // A real failure blocks first: nothing below may soften it.
  if (failed.length > 0) {
    return {
      decision: "block",
      reason: "failing_gates",
      counts,
      blockedBy,
      unverifiedBy,
      verifiedBy,
    };
  }

  if (required.length === 0) {
    // Vacuously green is the fail-open this RFC exists to forbid: "nothing was required" is not "everything passed".
    return {
      decision: "unverified",
      reason: "no_required_gates",
      counts,
      blockedBy,
      unverifiedBy,
      verifiedBy,
    };
  }

  if (counts.unverified > 0) {
    return {
      decision: "unverified",
      reason: skipped.length > 0 ? "skipped_gates" : "unverified_gates",
      counts,
      blockedBy,
      unverifiedBy,
      verifiedBy,
    };
  }

  return { decision: "pass", reason: "verified", counts, blockedBy, unverifiedBy, verifiedBy };
}

/**
 * The outcomes implied by change detection alone: unchanged gates are skipped, the rest have not run yet.
 *
 * This is what a gate evaluation knows before any check result arrives — and it is deliberately never a pass.
 * A supplied result replaces the `unverified`/`skipped` reading only for a gate that was required *and* not
 * skipped: evidence for a run the plan did not require is not attributable to this decision, and letting it
 * override a skip would restore the "skip reported as pass" defect through the back door.
 */
export function changeOutcomes(plan: GatePlan): GateOutcome[] {
  return plan.gates.map((change) => outcomeForChange(change));
}

function outcomeForChange(change: GateChange): GateOutcome {
  if (!change.required) return { gateKey: change.gateKey, status: "not_required" };
  if (change.skipKey) {
    return {
      gateKey: change.gateKey,
      status: "skipped",
      reason: change.reason,
      skipKey: change.skipKey,
    };
  }
  return { gateKey: change.gateKey, status: "unverified", reason: "not_run" };
}
