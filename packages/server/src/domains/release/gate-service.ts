import { ContractError, ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { digestOf } from "../../platform/utils/canonical-json";
import type { EvidenceRecord, EvidenceService } from "../evidence/ports";
import {
  detectGateChanges,
  type GateChange,
  type GateChangeReason,
  type GateChangeStatus,
  type GatePlan,
  type GateSkip,
  RELEASE_GATES,
  type ReleaseGateKey,
  releaseUnitOf,
} from "./change-detection";
import {
  changeOutcomes,
  deriveReleaseDecision,
  type GateOutcome,
  type GateOutcomeStatus,
  type ReleaseGateVerdict,
  worstOutcomeForGate,
} from "./gate-verdict";
import type { ReleaseDTO } from "./ports";

/**
 * Release gate decisions: detect, skip what did not change, record why, derive the verdict.
 *
 * One Evidence record per decision (RFC §8), not per check. A skipped gate is not silent: it appears in
 * `data.skips` with its key, its reason and the release it was compared against, and the record's `decision` can
 * never be `pass` while a skip exists there.
 *
 * The control release is the release currently serving — the environment selector's active release. Change
 * detection compares the candidate against the thing it would replace, which is exactly what §4's "same data"
 * comparison is about and the only basis on which "this gate did not change" is a claim about the change.
 */
export const RELEASE_GATE_DECISION_TYPE = "platform.release.gate";

/** An outcome produced by a gate that actually ran. A result, never a verdict: `pass` is derived, never passed in. */
export type GateResultInput = {
  readonly gateKey: ReleaseGateKey;
  readonly status: "pass" | "fail" | "unverified";
  readonly failingCheckIds?: readonly string[];
  readonly detail?: string;
};

export type GateEvaluationInput = {
  readonly release: ReleaseDTO;
  /** The release this one would replace, or null when there is none (first release, or no selector row). */
  readonly control: ReleaseDTO | null;
  /** Results for gates that ran. Results for a skipped gate are ignored — see `applyOutcomes`. */
  readonly outcomes?: readonly GateResultInput[];
};

export type GateEvaluationRow = {
  readonly gateKey: ReleaseGateKey;
  readonly required: boolean;
  readonly status: GateOutcomeStatus;
  readonly change: GateChangeStatus;
  readonly reason: string;
  readonly checks: readonly string[];
  readonly skipKey: string | null;
  readonly basisReleaseId: string | null;
  readonly failingCheckIds: readonly string[];
};

export type GateEvaluation = {
  readonly releaseId: string;
  readonly checksVersion: string;
  readonly controlReleaseId: string | null;
  /** True when nothing was written to Evidence. */
  readonly dryRun: boolean;
  readonly decision: ReleaseGateVerdict["decision"];
  readonly reason: ReleaseGateVerdict["reason"];
  readonly counts: ReleaseGateVerdict["counts"];
  readonly blockedBy: readonly ReleaseGateKey[];
  readonly gates: readonly GateEvaluationRow[];
  readonly skips: readonly GateSkip[];
  readonly evidenceId: string | null;
};

export interface ReleaseGateService {
  /** Pure change detection: which gates changed, which may be skipped, and the key for each skip. */
  plan(release: ReleaseDTO, control: ReleaseDTO | null): GatePlan;
  /** The evaluation change detection implies, without writing evidence. Never a `pass`. */
  preview(input: GateEvaluationInput): GateEvaluation;
  /** The same evaluation, recorded as one `platform.release.gate` Evidence row. */
  record(input: GateEvaluationInput & { actor: string }): Promise<GateEvaluation>;
  /** The latest recorded decision for a release, as it was recorded. */
  latest(orgId: string, releaseId: string): Promise<GateEvaluation | null>;
}

/**
 * Vocabulary maps for reading a stored row.
 *
 * Each is `satisfies Record<Union, Union>`, so adding a member to a union without adding it here is a **type
 * error** — the class of bug that let `always_required` exist in the fold but not be readable. They stay
 * `Record<string, …>` at the lookup site because the input is untrusted text.
 */
const OUTCOME_STATUSES = {
  pass: "pass",
  fail: "fail",
  unverified: "unverified",
  skipped: "skipped",
  not_required: "not_required",
} as const satisfies Record<GateOutcomeStatus, GateOutcomeStatus>;

const CHANGE_STATUSES = {
  changed: "changed",
  unchanged: "unchanged",
  unknown: "unknown",
} as const satisfies Record<GateChangeStatus, GateChangeStatus>;

const CHANGE_REASONS = {
  input_changed: "input_changed",
  checks_version_changed: "checks_version_changed",
  unchanged_since_control: "unchanged_since_control",
  always_required: "always_required",
  no_control_release: "no_control_release",
  control_is_candidate: "control_is_candidate",
  not_required: "not_required",
} as const satisfies Record<GateChangeReason, GateChangeReason>;

const DECISIONS = {
  pass: "pass",
  block: "block",
  unverified: "unverified",
} as const satisfies Record<ReleaseGateVerdict["decision"], ReleaseGateVerdict["decision"]>;

const VERDICT_REASONS = {
  verified: "verified",
  failing_gates: "failing_gates",
  skipped_gates: "skipped_gates",
  unverified_gates: "unverified_gates",
  no_required_gates: "no_required_gates",
} as const satisfies Record<ReleaseGateVerdict["reason"], ReleaseGateVerdict["reason"]>;

/** A stored enum member, or null. One guard for all five maps: the value must be a key of the map. */
function memberOf<T extends string>(map: Readonly<Record<string, T>>, value: string): T | null {
  for (const key of Object.keys(map)) {
    if (key !== value) continue;
    return map[key] ?? null;
  }
  return null;
}

/** A stored gate key, or null. Derived from the catalogue so a renamed gate cannot be read as another. */
function asGateKey(value: string): ReleaseGateKey | null {
  return RELEASE_GATES.find((gate) => gate.key === value)?.key ?? null;
}

/**
 * Fold detection with whatever ran.
 *
 * Three rules, all about not letting evidence be laundered into a promotable state:
 *
 *  - **a supplied failure is never dropped.** A result reported for a gate the plan skipped, or did not require,
 *    still reaches the fold when it is a `fail` (or an `unverified`): the report can only make the decision weaker,
 *    and dropping it would turn a known failure into an acknowledgeable `unverified` (§5 rule 1). Its
 *    `failingCheckIds` travel with it.
 *  - **a supplied pass cannot upgrade a skip.** The plan decided the gate cannot be affected by this release, so a
 *    pass claimed for it is not attributable to this decision; honouring it would restore the "skip reported as
 *    pass" defect.
 *  - **every result for a live gate is kept**, never collapsed by arrival: `[fail, pass]` must reach the fold as
 *    both so the worst-wins rule sees the failure. The displayed row is the worst of them, for the same reason.
 *
 * A result whose gate key is not in the catalogue is ignored rather than counted: it names nothing this gate
 * verifies, so it can neither verify nor block the decision.
 */
function applyOutcomes(
  plan: GatePlan,
  results: readonly GateResultInput[],
  evidenceId: string | null,
  dryRun: boolean,
): GateEvaluation {
  const known = new Set<ReleaseGateKey>(RELEASE_GATES.map((gate) => gate.key));
  const suppliedByGate = new Map<ReleaseGateKey, GateResultInput[]>();
  for (const result of results) {
    if (!known.has(result.gateKey)) continue;
    const list = suppliedByGate.get(result.gateKey) ?? [];
    list.push(result);
    suppliedByGate.set(result.gateKey, list);
  }

  const detected = new Map(changeOutcomes(plan).map((outcome) => [outcome.gateKey, outcome]));
  const outcomes: GateOutcome[] = [];
  const rows: GateEvaluationRow[] = [];

  for (const change of plan.gates) {
    const base: GateOutcome = detected.get(change.gateKey) ?? {
      gateKey: change.gateKey,
      status: "unverified",
      reason: "not_run",
    };
    const supplied = suppliedByGate.get(change.gateKey) ?? [];
    if (supplied.length === 0) {
      outcomes.push(base);
      rows.push(row(change, base));
      continue;
    }

    // Only a result that makes the gate weaker may act on a gate the plan skipped or did not require.
    const blocking = base.status === "skipped" || base.status === "not_required";
    const ran: GateOutcome[] = supplied
      .filter((result) => !blocking || result.status !== "pass")
      .map((result) => ({
        gateKey: change.gateKey,
        status: result.status,
        reason: "ran",
        ...(result.failingCheckIds ? { failingCheckIds: result.failingCheckIds } : {}),
      }));
    if (ran.length === 0) {
      outcomes.push(base);
      rows.push(row(change, base));
      continue;
    }

    if (blocking) {
      // The plan's own outcome and the reported ones both count; the worse wins, so a `fail` blocks.
      const effective = worstOutcomeForGate(change.gateKey, [base, ...ran]) ?? base;
      outcomes.push(effective);
      rows.push(row(change, withFailures(effective, ran)));
      continue;
    }

    // Every result reaches the fold; the row shows the worst, which is what the fold will conclude.
    outcomes.push(...ran);
    rows.push(row(change, withFailures(worstOutcomeForGate(change.gateKey, ran) ?? base, ran)));
  }

  const verdict = deriveReleaseDecision(outcomes);
  // The effective skips, not the plan's: a gate that was skipped and then reported as failed is not a skip, and
  // its row no longer carries a key.
  const skipped = new Set(
    rows.filter((entry) => entry.status === "skipped").map((entry) => entry.gateKey),
  );
  return {
    releaseId: plan.releaseId,
    checksVersion: plan.checksVersion,
    controlReleaseId: plan.controlReleaseId,
    dryRun,
    decision: verdict.decision,
    reason: verdict.reason,
    counts: verdict.counts,
    blockedBy: verdict.blockedBy,
    gates: rows,
    skips: plan.skips.filter((skip) => skipped.has(skip.gateKey)),
    evidenceId,
  };
}

/**
 * The displayed outcome for a gate carries **every** failing check id reported for it.
 *
 * Collapsing to the worst outcome is right for the verdict, but two failures of equal severity would otherwise keep
 * only the first one's checks — and Evidence is the record of *what* failed, not just how many gates did.
 */
function withFailures(outcome: GateOutcome, reported: readonly GateOutcome[]): GateOutcome {
  const ids = [
    ...new Set(
      [outcome, ...reported].flatMap((entry) => entry.failingCheckIds ?? []).filter(Boolean),
    ),
  ].sort();
  return ids.length === 0 ? outcome : { ...outcome, failingCheckIds: ids };
}

/**
 * One row per gate, as the decision saw it.
 *
 * `skipKey` is present only on a skipped row: a skip means "we did not run this, by key", so a gate that ended up
 * failing is not skipped even if the plan had skipped it.
 *
 * A gate that has not produced a result reports the **plan's** reason (`always_required`, `input_changed`,
 * `no_control_release`, …), so Evidence distinguishes a precondition from a gate that merely has not run yet.
 */
function row(change: GateChange, outcome: GateOutcome): GateEvaluationRow {
  return {
    gateKey: change.gateKey,
    required: change.required,
    status: outcome.status,
    change: change.status,
    reason: outcome.reason === "not_run" ? change.reason : (outcome.reason ?? change.reason),
    checks: change.checks,
    skipKey: outcome.status === "skipped" ? change.skipKey : null,
    basisReleaseId: change.basisReleaseId,
    failingCheckIds: outcome.failingCheckIds ?? [],
  };
}

export function createReleaseGateService(evidence?: EvidenceService): ReleaseGateService {
  const service: ReleaseGateService = {
    plan: (release, control) =>
      detectGateChanges(releaseUnitOf(release), control ? releaseUnitOf(control) : null),

    preview: (input) =>
      applyOutcomes(service.plan(input.release, input.control), input.outcomes ?? [], null, true),

    async record(input) {
      if (!evidence)
        throw new ServiceUnavailableError("evidence service is required to record a gate decision");
      const evaluation = applyOutcomes(
        service.plan(input.release, input.control),
        input.outcomes ?? [],
        null,
        false,
      );
      // A decision is identified by the release, what verified means, what the gates concluded, and *which checks
      // failed* — deduplicating two decisions that differ only in their failing checks would lose the answer to
      // "what broke". Re-running the same evaluation still dedupes instead of flooding the audit kernel.
      const decisionId = digestOf(
        {
          releaseId: evaluation.releaseId,
          checksVersion: evaluation.checksVersion,
          controlReleaseId: evaluation.controlReleaseId,
          decision: evaluation.decision,
          gates: evaluation.gates.map((gate) => ({
            gateKey: gate.gateKey,
            status: gate.status,
            change: gate.change,
            reason: gate.reason,
            skipKey: gate.skipKey,
            failingCheckIds: [...gate.failingCheckIds].sort(),
          })),
        },
        "release.gate.decision",
      );
      const record = await evidence.appendRecord({
        orgId: input.release.orgId,
        type: RELEASE_GATE_DECISION_TYPE,
        subjectType: "platform.release",
        subjectId: evaluation.releaseId,
        source: "release.gate",
        // RFC §8: one record per decision, correlated by the decision id — not by the release, which would merge
        // every decision ever made about it into one stream.
        correlationId: decisionId,
        idempotencyKey: `release.gate:${evaluation.releaseId}:${decisionId}`,
        occurredAt: new Date(),
        data: {
          mode: "gate",
          decision: evaluation.decision,
          reason: evaluation.reason,
          releaseId: evaluation.releaseId,
          checksVersion: evaluation.checksVersion,
          controlReleaseId: evaluation.controlReleaseId,
          counts: { ...evaluation.counts },
          blockedBy: [...evaluation.blockedBy],
          gates: evaluation.gates.map((gate) => ({ ...gate })),
          skips: evaluation.skips.map((skip) => ({ ...skip })),
          failingCheckIds: [
            ...new Set(evaluation.gates.flatMap((gate) => gate.failingCheckIds)),
          ].slice(0, 50),
          actor: input.actor,
        },
      });
      return { ...evaluation, evidenceId: record.id };
    },

    async latest(orgId, releaseId) {
      if (!evidence) return null;
      const rows = await evidence.listRecords({
        orgId,
        type: RELEASE_GATE_DECISION_TYPE,
        subjectId: releaseId,
        limit: 1,
      });
      const latest = rows[0];
      return latest ? readRecord(latest) : null;
    },
  };

  return service;
}

function unreadable(detail: string): ContractError {
  // A stored decision that does not parse is a contract violation, not an outage: 503 would invite a retry of a
  // request that can never succeed, and 404 would claim the decision does not exist.
  return new ContractError("recorded gate decision", [detail]);
}

function recordOf(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw unreadable(`${label} is not an object`);
  return value as Record<string, unknown>;
}

function stringOf(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  if (typeof value !== "string") throw unreadable(`${key} is not a string`);
  return value;
}

function nullableStringOf(data: Record<string, unknown>, key: string): string | null {
  const value = data[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw unreadable(`${key} is not a string`);
  return value;
}

function stringsOf(data: Record<string, unknown>, key: string): string[] {
  const value = data[key];
  if (!Array.isArray(value)) throw unreadable(`${key} is not an array`);
  return value.map((entry) => {
    if (typeof entry !== "string") throw unreadable(`${key} contains a non-string`);
    return entry;
  });
}

function arrayOf(data: Record<string, unknown>, key: string): unknown[] {
  const value = data[key];
  if (!Array.isArray(value)) throw unreadable(`${key} is not an array`);
  return value;
}

function countOf(counts: Record<string, unknown>, key: string): number {
  const value = counts[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0)
    throw unreadable(`counts.${key} is not a non-negative integer`);
  return value;
}

function gateKeyOf(data: Record<string, unknown>, key: string): ReleaseGateKey {
  const gateKey = asGateKey(stringOf(data, key));
  if (!gateKey) throw unreadable(`${key} names an unknown gate`);
  return gateKey;
}

/**
 * Read a recorded decision back.
 *
 * Deliberately strict, and **derived**: `decision`, `reason`, `counts` and `blockedBy` are recomputed from the
 * stored gates, and the structural invariants the wire contract enforces are re-checked here — unique gate keys,
 * `skips` equal to the skipped gate set, a skipped gate carrying its key. A row this module wrote always agrees
 * with itself, so a disagreement means the row was written by something else or edited; echoing the stored labels
 * would let a stored `pass` sit next to skipped or failed gates, which is the upgrade this lane exists to make
 * unrepresentable.
 *
 * The wire refinement (`releaseGateDecisionDtoSchema`) states the same invariants for a payload. It is not reused
 * here because the contracts barrel does not export these schemas yet (see the lane's wiring request) and the
 * storage boundary must not depend on an export it cannot import; the rules are asserted by this function's tests
 * on both boundaries.
 */
function readRecord(record: EvidenceRecord): GateEvaluation {
  const data = recordOf(record.data, "data");
  const storedDecision = memberOf(DECISIONS, stringOf(data, "decision"));
  if (!storedDecision) throw unreadable(`unknown decision ${stringOf(data, "decision")}`);
  // The stored reason is checked for vocabulary here and for agreement with the gates below.
  if (!memberOf(VERDICT_REASONS, stringOf(data, "reason")))
    throw unreadable(`unknown verdict reason ${stringOf(data, "reason")}`);
  const counts = recordOf(data.counts, "counts");

  const gates = arrayOf(data, "gates").map((entry, index): GateEvaluationRow => {
    const gate = recordOf(entry, `gates[${index}]`);
    const gateKey = gateKeyOf(gate, "gateKey");
    const status = memberOf(OUTCOME_STATUSES, stringOf(gate, "status"));
    if (!status) throw unreadable(`unknown gate status for ${gateKey}`);
    const change = memberOf(CHANGE_STATUSES, stringOf(gate, "change"));
    if (!change) throw unreadable(`unknown change status for ${gateKey}`);
    if (typeof gate.required !== "boolean")
      throw unreadable(`required is not a boolean for ${gateKey}`);
    const skipKey = nullableStringOf(gate, "skipKey");
    if (status === "skipped" && !skipKey)
      throw unreadable(`gates[${gateKey}].skipKey is missing on a skipped gate`);
    if (status !== "skipped" && skipKey)
      throw unreadable(`gates[${gateKey}].skipKey is set on a gate that is not skipped`);
    return {
      gateKey,
      required: gate.required,
      status,
      change,
      reason: stringOf(gate, "reason"),
      checks: stringsOf(gate, "checks"),
      skipKey,
      basisReleaseId: nullableStringOf(gate, "basisReleaseId"),
      failingCheckIds: stringsOf(gate, "failingCheckIds"),
    };
  });

  const seen = new Set<ReleaseGateKey>();
  for (const gate of gates) {
    if (seen.has(gate.gateKey)) throw unreadable(`duplicate gate ${gate.gateKey} in the decision`);
    seen.add(gate.gateKey);
  }

  const skipped = gates.filter((gate) => gate.status === "skipped");
  const skips = arrayOf(data, "skips").map((entry, index): GateSkip => {
    const skip = recordOf(entry, `skips[${index}]`);
    const gateKey = gateKeyOf(skip, "gateKey");
    const skipReason = memberOf(CHANGE_REASONS, stringOf(skip, "reason"));
    if (!skipReason) throw unreadable(`unknown skip reason for ${gateKey}`);
    return {
      gateKey,
      skipKey: stringOf(skip, "skipKey"),
      reason: skipReason,
      basisReleaseId: nullableStringOf(skip, "basisReleaseId"),
    };
  });
  if (
    skips.length !== skipped.length ||
    skipped.some((gate) => !skips.some((skip) => skip.gateKey === gate.gateKey))
  )
    throw unreadable("skips must list exactly the gates whose status is skipped");

  const derived = deriveReleaseDecision(
    gates.map(
      (gate): GateOutcome =>
        gate.failingCheckIds.length > 0
          ? {
              gateKey: gate.gateKey,
              status: gate.status,
              reason: gate.reason,
              failingCheckIds: gate.failingCheckIds,
            }
          : { gateKey: gate.gateKey, status: gate.status, reason: gate.reason },
    ),
  );
  const storedBlockedBy = stringsOf(data, "blockedBy").map((value) => {
    const gateKey = asGateKey(value);
    if (!gateKey) throw unreadable("blockedBy names an unknown gate");
    return gateKey;
  });

  if (derived.decision !== storedDecision) {
    throw unreadable(
      `stored decision is ${storedDecision} but its gates derive ${derived.decision}`,
    );
  }
  // The reason is a function of the gates too, so a stored one that names a different outcome is a second lie.
  if (derived.reason !== stringOf(data, "reason")) {
    throw unreadable(
      `stored reason is ${stringOf(data, "reason")} but its gates derive ${derived.reason}`,
    );
  }
  if (derived.counts.verified !== countOf(counts, "verified"))
    throw unreadable("counts.verified disagrees with the stored gates");
  if (derived.counts.unverified !== countOf(counts, "unverified"))
    throw unreadable("counts.unverified disagrees with the stored gates");
  if (derived.counts.failed !== countOf(counts, "failed"))
    throw unreadable("counts.failed disagrees with the stored gates");
  if (derived.counts.skipped !== countOf(counts, "skipped"))
    throw unreadable("counts.skipped disagrees with the stored gates");
  if (derived.counts.notRequired !== countOf(counts, "notRequired"))
    throw unreadable("counts.notRequired disagrees with the stored gates");
  // Sorted sets: the gate order is a detail of how the row was written, not part of what it means.
  const derivedBlockers = [...derived.blockedBy].sort();
  const storedBlockers = [...storedBlockedBy].sort();
  if (
    derivedBlockers.length !== storedBlockers.length ||
    derivedBlockers.some((gateKey, index) => gateKey !== storedBlockers[index])
  )
    throw unreadable("blockedBy disagrees with the stored gates");

  return {
    releaseId: stringOf(data, "releaseId"),
    checksVersion: stringOf(data, "checksVersion"),
    controlReleaseId: nullableStringOf(data, "controlReleaseId"),
    dryRun: false,
    decision: derived.decision,
    // Derived, not echoed: a stored `pass` with a `skipped_gates` reason reading back as pass is the bug, and a
    // stored reason that disagrees with the gates would otherwise survive the decision check.
    reason: derived.reason,
    counts: derived.counts,
    blockedBy: derived.blockedBy,
    gates,
    skips,
    evidenceId: record.id,
  };
}
