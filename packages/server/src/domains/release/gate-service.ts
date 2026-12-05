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
  worstOutcome,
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

const OUTCOME_STATUSES: Readonly<Record<string, GateOutcomeStatus>> = {
  pass: "pass",
  fail: "fail",
  unverified: "unverified",
  skipped: "skipped",
  not_required: "not_required",
};

const CHANGE_STATUSES: Readonly<Record<string, GateChangeStatus>> = {
  changed: "changed",
  unchanged: "unchanged",
  unknown: "unknown",
};

const CHANGE_REASONS: Readonly<Record<string, GateChangeReason>> = {
  input_changed: "input_changed",
  checks_version_changed: "checks_version_changed",
  unchanged_since_control: "unchanged_since_control",
  no_control_release: "no_control_release",
  control_is_candidate: "control_is_candidate",
  not_required: "not_required",
};

const DECISIONS: Readonly<Record<string, ReleaseGateVerdict["decision"]>> = {
  pass: "pass",
  block: "block",
  unverified: "unverified",
};

const VERDICT_REASONS: Readonly<Record<string, ReleaseGateVerdict["reason"]>> = {
  verified: "verified",
  failing_gates: "failing_gates",
  skipped_gates: "skipped_gates",
  unverified_gates: "unverified_gates",
  no_required_gates: "no_required_gates",
};

/** A stored gate key, or null. Derived from the catalogue so a renamed gate cannot be read as another. */
function asGateKey(value: string): ReleaseGateKey | null {
  return RELEASE_GATES.find((gate) => gate.key === value)?.key ?? null;
}

/**
 * Fold detection with whatever ran.
 *
 * Two rules, both about not letting evidence be laundered into a pass:
 *
 *  - a gate that change detection skipped keeps its `skipped` outcome even if a result was supplied for it: the
 *    plan decided that this gate cannot be affected by this release, so a result claimed for it is not
 *    attributable to this decision — and honouring it would let a caller turn §3's "unchanged means unverified"
 *    rule into a pass.
 *  - every supplied result is *kept*, never collapsed by arrival: `[fail, pass]` for one gate must reach the fold
 *    as both, so the worst-wins rule sees the failure. The displayed row is the worst of them, for the same reason.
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
    if (supplied.length === 0 || base.status === "skipped" || base.status === "not_required") {
      outcomes.push(base);
      rows.push(row(change, base));
      continue;
    }

    const ran: GateOutcome[] = supplied.map((result) => ({
      gateKey: change.gateKey,
      status: result.status,
      reason: "ran",
      ...(result.failingCheckIds ? { failingCheckIds: result.failingCheckIds } : {}),
    }));
    // Every result reaches the fold; the row shows the worst, which is what the fold will conclude.
    outcomes.push(...ran);
    const worst = worstOutcome(ran) ?? base;
    rows.push(row(change, worst));
  }

  const verdict = deriveReleaseDecision(outcomes);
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
    skips: plan.skips,
    evidenceId,
  };
}

function row(change: GateChange, outcome: GateOutcome): GateEvaluationRow {
  return {
    gateKey: change.gateKey,
    required: change.required,
    status: outcome.status,
    change: change.status,
    reason: outcome.reason ?? change.reason,
    checks: change.checks,
    skipKey: change.skipKey,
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
      // A decision is identified by the release, what verified means, and what the gates concluded. Re-running
      // the same evaluation therefore dedupes instead of flooding the audit kernel with identical rows.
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
 * Deliberately strict, and **derived**: the stored `decision`, `counts` and `blockedBy` are not trusted, they are
 * recomputed from the stored gates and compared. A row this module wrote always agrees with itself, so a
 * disagreement means the row was written by something else or edited — and a reader that echoed the stored
 * `decision` would let a stored `pass` sit next to skipped or failed gates, which is exactly the upgrade this lane
 * exists to make unrepresentable.
 */
function readRecord(record: EvidenceRecord): GateEvaluation {
  const data = recordOf(record.data, "data");
  const storedDecision = DECISIONS[stringOf(data, "decision")];
  if (!storedDecision) throw unreadable(`unknown decision ${stringOf(data, "decision")}`);
  const reason = VERDICT_REASONS[stringOf(data, "reason")];
  if (!reason) throw unreadable(`unknown verdict reason ${stringOf(data, "reason")}`);
  const counts = recordOf(data.counts, "counts");

  const gates = arrayOf(data, "gates").map((entry, index): GateEvaluationRow => {
    const gate = recordOf(entry, `gates[${index}]`);
    const gateKey = gateKeyOf(gate, "gateKey");
    const status = OUTCOME_STATUSES[stringOf(gate, "status")];
    if (!status) throw unreadable(`unknown gate status for ${gateKey}`);
    const change = CHANGE_STATUSES[stringOf(gate, "change")];
    if (!change) throw unreadable(`unknown change status for ${gateKey}`);
    if (typeof gate.required !== "boolean")
      throw unreadable(`required is not a boolean for ${gateKey}`);
    return {
      gateKey,
      required: gate.required,
      status,
      change,
      reason: stringOf(gate, "reason"),
      checks: stringsOf(gate, "checks"),
      skipKey: nullableStringOf(gate, "skipKey"),
      basisReleaseId: nullableStringOf(gate, "basisReleaseId"),
      failingCheckIds: stringsOf(gate, "failingCheckIds"),
    };
  });

  const skips = arrayOf(data, "skips").map((entry, index): GateSkip => {
    const skip = recordOf(entry, `skips[${index}]`);
    const gateKey = gateKeyOf(skip, "gateKey");
    const skipReason = CHANGE_REASONS[stringOf(skip, "reason")];
    if (!skipReason) throw unreadable(`unknown skip reason for ${gateKey}`);
    return {
      gateKey,
      skipKey: stringOf(skip, "skipKey"),
      reason: skipReason,
      basisReleaseId: nullableStringOf(skip, "basisReleaseId"),
    };
  });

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
  if (
    derived.blockedBy.length !== storedBlockedBy.length ||
    derived.blockedBy.some((gateKey, index) => gateKey !== storedBlockedBy[index])
  )
    throw unreadable("blockedBy disagrees with the stored gates");

  return {
    releaseId: stringOf(data, "releaseId"),
    checksVersion: stringOf(data, "checksVersion"),
    controlReleaseId: nullableStringOf(data, "controlReleaseId"),
    dryRun: false,
    decision: derived.decision,
    reason,
    counts: derived.counts,
    blockedBy: derived.blockedBy,
    gates,
    skips,
    evidenceId: record.id,
  };
}
