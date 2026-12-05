import {
  ConflictError,
  ContractError,
  ServiceUnavailableError,
} from "../../kernel/errors/domain-error";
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
  type DifferentialDerivationOptions,
  type DifferentialEvidence,
  type DifferentialPlanView,
  deriveDifferentialOutcomes,
  differentialFailureCheckIds,
  differentialPlanView,
  executableGateKeys,
  isDifferentialEvidenceEmpty,
  parseStoredDifferential,
  validateDifferentialEvidence,
} from "./differential";
import {
  changeOutcomes,
  deriveReleaseDecision,
  type GateOutcome,
  type GateOutcomeStatus,
  type ReleaseGateDecision,
  type ReleaseGateVerdict,
  worstOutcomeForGate,
} from "./gate-verdict";
import type { DifferentialExecutor, ReleaseDTO, ReleasePromotionGate } from "./ports";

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

/** One acknowledgement row per acknowledged `unverified` decision (§5: the gap is recorded, not erased). */
export const RELEASE_GATE_ACKNOWLEDGEMENT_TYPE = "platform.release.gate.acknowledged";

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
  /** Results for gates that ran. Results for a skipped gate are ignored - see `applyOutcomes`. */
  readonly outcomes?: readonly GateResultInput[];
  /**
   * What the differential checks observed (RFC §4/§9/§10). Absence of a family means "not reported", which leaves
   * that gate unverified; a reported family is folded against the checks its gate declares.
   */
  readonly differential?: DifferentialEvidence;
};

/**
 * A run: execute what the plan requires (or take the caller's observations), fold, and record unless dry.
 */
export type GateRunInput = GateEvaluationInput & {
  readonly actor: string;
  readonly dryRun?: boolean;
};

/** The port types live in `ports.ts`; re-exported here because the gate service is their first consumer. */
export type {
  DifferentialExecutor,
  DifferentialExecutorInput,
  ReleasePromotionGate,
} from "./ports";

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
  /** `differential` exactly when the decision composed evidence; derived from the evidence, never supplied. */
  readonly mode: "gate" | "differential";
  /** True when nothing was written to Evidence. */
  readonly dryRun: boolean;
  readonly decision: ReleaseGateVerdict["decision"];
  readonly reason: ReleaseGateVerdict["reason"];
  readonly counts: ReleaseGateVerdict["counts"];
  readonly blockedBy: readonly ReleaseGateKey[];
  readonly gates: readonly GateEvaluationRow[];
  readonly skips: readonly GateSkip[];
  /** The evidence this decision composed; null when the decision was made without a differential run. */
  readonly differential: DifferentialEvidence | null;
  readonly evidenceId: string | null;
};

/** One recorded acknowledgement of an `unverified` decision (RFC §5: promotion may proceed only with one). */
export type GateAcknowledgement = {
  readonly releaseId: string;
  /** The decision being acknowledged, by its evidence id. */
  readonly evidenceId: string;
  readonly checksVersion: string;
  readonly reason: string;
  readonly actor: string;
  readonly acknowledgedAt: Date;
  readonly recordId: string;
};

export type GateAcknowledgementInput = {
  readonly orgId: string;
  readonly releaseId: string;
  /** The decision being acknowledged. Required so a decision recorded in between cannot be signed by accident. */
  readonly evidenceId: string;
  readonly reason: string;
  readonly actor: string;
};

export interface ReleaseGateService {
  /** Pure change detection: which gates changed, which may be skipped, and the key for each skip. */
  plan(release: ReleaseDTO, control: ReleaseDTO | null): GatePlan;
  /** The evaluation change detection implies, without writing evidence. Never a `pass`. */
  preview(input: GateEvaluationInput): GateEvaluation;
  /** The same evaluation, recorded as one `platform.release.gate` Evidence row. */
  record(input: GateEvaluationInput & { actor: string }): Promise<GateEvaluation>;
  /**
   * Run the differential protocol: detect, skip what did not change, execute the gates that must run (or take the
   * caller's observations), derive the verdict, and record it unless `dryRun`.
   */
  run(input: GateRunInput): Promise<GateEvaluation>;
  /** The latest recorded decision for a release, as it was recorded. */
  latest(orgId: string, releaseId: string): Promise<GateEvaluation | null>;
  /**
   * Recorded decisions newest first, bounded. The promotion gate reads history because a **later unverified
   * decision must not clear an earlier block**: only a newer `pass` supersedes one.
   */
  history(orgId: string, releaseId: string, limit?: number): Promise<GateEvaluation[]>;
  /** Record one acknowledgement of an `unverified` decision. A `block` can never be acknowledged. */
  acknowledge(input: GateAcknowledgementInput): Promise<GateAcknowledgement>;
  /** True when this exact decision (by evidence id) has a recorded acknowledgement. */
  hasAcknowledgement(orgId: string, releaseId: string, evidenceId: string): Promise<boolean>;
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

const MODES = {
  gate: "gate",
  differential: "differential",
} as const satisfies Record<GateEvaluation["mode"], GateEvaluation["mode"]>;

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
  differential: DifferentialEvidence | undefined,
  evidenceId: string | null,
  dryRun: boolean,
  asOf: Date = new Date(),
): GateEvaluation {
  // Validate before folding: a writer must never compose evidence the reader would refuse. The route also parses
  // the wire shape, but a direct service caller (or a runner) does not, so this is the writer-side boundary.
  const evidence = differential ? validateDifferentialEvidence(differential) : {};
  const composed = isDifferentialEvidenceEmpty(evidence) ? null : evidence;
  const now = asOf;

  const known = new Set<ReleaseGateKey>(RELEASE_GATES.map((gate) => gate.key));
  const suppliedByGate = new Map<ReleaseGateKey, GateResultInput[]>();
  for (const result of results) {
    if (!known.has(result.gateKey)) continue;
    const list = suppliedByGate.get(result.gateKey) ?? [];
    list.push(result);
    suppliedByGate.set(result.gateKey, list);
  }
  // The differential evidence becomes results of the same shape, so it goes through the same worst-wins fold: a
  // regression is a failure, an unverifiable comparison is not a pass, and a pass cannot upgrade a skipped gate.
  if (composed) {
    for (const derived of deriveDifferentialOutcomes(differentialPlanView(plan), composed, {
      asOf: now,
    })) {
      const list = suppliedByGate.get(derived.gateKey) ?? [];
      list.push({
        gateKey: derived.gateKey,
        status: derived.status,
        ...(derived.failingCheckIds.length > 0 ? { failingCheckIds: derived.failingCheckIds } : {}),
      });
      suppliedByGate.set(derived.gateKey, list);
    }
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
      const effective = mustVerifyOutcome(change, base);
      outcomes.push(effective);
      rows.push(row(change, effective));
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
      const effective = mustVerifyOutcome(change, base);
      outcomes.push(effective);
      rows.push(row(change, effective));
      continue;
    }

    if (blocking) {
      // The plan's own outcome and the reported ones both count; the worse wins, so a `fail` blocks.
      const effective = mustVerifyOutcome(
        change,
        worstOutcomeForGate(change.gateKey, [base, ...ran]) ?? base,
      );
      outcomes.push(effective);
      rows.push(row(change, withFailures(effective, ran)));
      continue;
    }

    // Every result reaches the fold; the row shows the worst, which is what the fold will conclude.
    outcomes.push(...ran.map((outcome) => mustVerifyOutcome(change, outcome)));
    rows.push(
      row(
        change,
        mustVerifyOutcome(
          change,
          withFailures(worstOutcomeForGate(change.gateKey, ran) ?? base, ran),
        ),
      ),
    );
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
    mode: composed ? "differential" : "gate",
    dryRun,
    decision: verdict.decision,
    reason: verdict.reason,
    counts: verdict.counts,
    blockedBy: verdict.blockedBy,
    gates: rows,
    skips: plan.skips.filter((skip) => skipped.has(skip.gateKey)),
    differential: composed,
    evidenceId,
  };
}

/**
 * RFC §5 rule 3: a required must-verify gate that detection did not prove unchanged may not be left `unverified`.
 *
 * A missing observation for a migration set or a contract boundary becomes a **failure** by policy. The row names
 * the checks that should have run, so the decision says what was not verified rather than pretending it passed.
 * A gate detected `unchanged` is already proven unaffected by this release, so it keeps its skip.
 */
function mustVerifyOutcome(change: GateChange, outcome: GateOutcome): GateOutcome {
  const spec = RELEASE_GATES.find((gate) => gate.key === change.gateKey);
  if (!spec?.mustVerify || !change.required || change.status === "unchanged") return outcome;
  if (outcome.status === "pass" || outcome.status === "fail") return outcome;
  return {
    gateKey: change.gateKey,
    status: "fail",
    reason: "must_verify",
    failingCheckIds:
      outcome.failingCheckIds && outcome.failingCheckIds.length > 0
        ? outcome.failingCheckIds
        : change.checks,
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

export function createReleaseGateService(
  evidence?: EvidenceService,
  executor?: DifferentialExecutor,
): ReleaseGateService {
  const service: ReleaseGateService = {
    plan: (release, control) =>
      detectGateChanges(releaseUnitOf(release), control ? releaseUnitOf(control) : null),

    preview: (input) =>
      applyOutcomes(
        service.plan(input.release, input.control),
        input.outcomes ?? [],
        input.differential,
        null,
        true,
      ),

    async record(input) {
      if (!evidence)
        throw new ServiceUnavailableError("evidence service is required to record a gate decision");
      const now = new Date();
      const evaluation = applyOutcomes(
        service.plan(input.release, input.control),
        input.outcomes ?? [],
        input.differential,
        null,
        false,
        now,
      );
      // Validate the row we are about to append through the same reader the promotion path uses. Evidence is
      // append-only: a row the reader refuses would poison this release's history (and every later promotion), and
      // the route's post-serialization parse is too late to prevent the write.
      assertPersistable(evaluation);
      // A decision is identified by the release, what verified means, what the gates concluded, and *which checks
      // failed* - deduplicating two decisions that differ only in their failing checks would lose the answer to
      // "what broke". Re-running the same evaluation still dedupes instead of flooding the audit kernel. The
      // evidence digest is part of the identity for the same reason: two runs whose gates agree but whose diff
      // observations differ are two different records of what was seen.
      const decisionId = digestOf(
        {
          releaseId: evaluation.releaseId,
          checksVersion: evaluation.checksVersion,
          controlReleaseId: evaluation.controlReleaseId,
          mode: evaluation.mode,
          decision: evaluation.decision,
          differential: evaluation.differential
            ? digestOf(evaluation.differential, "release.gate.differential")
            : null,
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
        // RFC §8: one record per decision, correlated by the decision id - not by the release, which would merge
        // every decision ever made about it into one stream.
        correlationId: decisionId,
        idempotencyKey: `release.gate:${evaluation.releaseId}:${decisionId}`,
        occurredAt: now,
        data: {
          // The evidence is carried on the same row as the decision it produced: one record per decision (§8),
          // and no second store for a differential that would need its own retention and correlation.
          mode: evaluation.mode,
          decision: evaluation.decision,
          reason: evaluation.reason,
          releaseId: evaluation.releaseId,
          checksVersion: evaluation.checksVersion,
          controlReleaseId: evaluation.controlReleaseId,
          differential: evaluation.differential ? { ...evaluation.differential } : null,
          // RFC §8 names these two fields explicitly; they were implicit in `differential` before.
          diffSummary: evaluation.differential?.diff ?? null,
          sample: {
            controlReleaseId: evaluation.controlReleaseId,
            executedGates: evaluation.gates
              .filter((gate) => gate.status !== "skipped" && gate.status !== "not_required")
              .map((gate) => gate.gateKey),
            skippedGates: evaluation.skips.map((skip) => skip.gateKey),
          },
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

    /**
     * The run.
     *
     * Detection happens once, here; the execution set is exactly the gates with no skip key (changed, unknown, or
     * a never-skippable precondition such as environment conformance). The runner is never asked to run a gate the
     * plan skipped. A caller that already has the observations (a check service posting its results) supplies them
     * and no runner is invoked: two executions of one run would be two truths about the same release.
     */
    async run(input) {
      const plan = service.plan(input.release, input.control);
      let differential = input.differential;
      if (differential === undefined && executor) {
        // A runner's output crosses the same writer boundary as a posted envelope: validate it before it can be
        // folded or appended, so a buggy runner cannot write a row the reader refuses.
        const executed = validateDifferentialEvidence(
          await executor({
            candidate: input.release,
            control: input.control,
            gates: executableGateKeys(plan),
            skips: plan.skips,
          }),
        );
        if (!isDifferentialEvidenceEmpty(executed)) differential = executed;
      }

      const withEvidence: GateEvaluationInput = {
        release: input.release,
        control: input.control,
        ...(input.outcomes ? { outcomes: input.outcomes } : {}),
        ...(differential ? { differential } : {}),
      };
      return input.dryRun
        ? service.preview(withEvidence)
        : service.record({ ...withEvidence, actor: input.actor });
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

    async history(orgId, releaseId, limit = 100) {
      if (!evidence)
        throw new ServiceUnavailableError(
          "evidence service is required to certify a promotion from recorded decisions",
        );
      const rows = await evidence.listRecords({
        orgId,
        type: RELEASE_GATE_DECISION_TYPE,
        subjectId: releaseId,
        limit,
      });
      // The adapter orders by `recordedAt` desc only; two decisions in one millisecond would have no defined
      // order, and the promotion rule is order-sensitive. The id is a stable tiebreak the service can apply
      // locally without changing the evidence store.
      const ordered = [...rows].sort((left, right) => {
        const byTime = (right.recordedAt?.getTime() ?? 0) - (left.recordedAt?.getTime() ?? 0);
        return byTime !== 0 ? byTime : right.id < left.id ? -1 : right.id > left.id ? 1 : 0;
      });
      return ordered.map(readRecord);
    },

    async acknowledge(input) {
      if (!evidence)
        throw new ServiceUnavailableError(
          "evidence service is required to acknowledge a gate decision",
        );
      // Find the decision by the evidence id the caller named, not "whatever is latest": a decision recorded
      // between the caller reading it and acknowledging it must not be signed by accident.
      const history = await service.history(input.orgId, input.releaseId, 100);
      const decision = history.find((entry) => entry.evidenceId === input.evidenceId);
      if (!decision) {
        throw new ConflictError("No recorded gate decision with that evidence id", {
          releaseId: input.releaseId,
          evidenceId: input.evidenceId,
        });
      }
      if (!decision.evidenceId) {
        throw new ConflictError("The recorded decision has no evidence id", {
          releaseId: input.releaseId,
        });
      }
      // §5: only inability to check is acknowledgeable. A real failure is fixed or rolled back, never signed off.
      if (decision.decision === "block") {
        throw new ConflictError("A blocking gate decision cannot be acknowledged", {
          releaseId: input.releaseId,
          evidenceId: decision.evidenceId,
          blockedBy: [...decision.blockedBy],
        });
      }
      if (decision.decision === "pass") {
        throw new ConflictError("A passing gate decision needs no acknowledgement", {
          releaseId: input.releaseId,
          evidenceId: decision.evidenceId,
        });
      }
      const acknowledgedAt = new Date();
      const record = await evidence.appendRecord({
        orgId: input.orgId,
        type: RELEASE_GATE_ACKNOWLEDGEMENT_TYPE,
        subjectType: "platform.release",
        subjectId: input.releaseId,
        source: "release.gate",
        correlationId: decision.evidenceId,
        idempotencyKey: `release.gate.ack:${input.releaseId}:${decision.evidenceId}`,
        occurredAt: acknowledgedAt,
        data: {
          mode: "acknowledgement",
          releaseId: input.releaseId,
          evidenceId: decision.evidenceId,
          checksVersion: decision.checksVersion,
          reason: input.reason,
          actor: input.actor,
          acknowledgedAt: acknowledgedAt.toISOString(),
        },
      });
      return {
        releaseId: input.releaseId,
        evidenceId: decision.evidenceId,
        checksVersion: decision.checksVersion,
        reason: input.reason,
        actor: input.actor,
        acknowledgedAt,
        recordId: record.id,
      };
    },

    async hasAcknowledgement(orgId, releaseId, evidenceId) {
      if (!evidence) return false;
      // Bounded: a release with more than 50 acknowledgements and no matching one in the newest 50 is treated as
      // unacknowledged, which refuses the promotion (fail closed). The bound is documented, not implied.
      const rows = await evidence.listRecords({
        orgId,
        type: RELEASE_GATE_ACKNOWLEDGEMENT_TYPE,
        subjectId: releaseId,
        limit: 50,
      });
      return rows.some((row) => {
        const data = row.data as Record<string, unknown>;
        return data.evidenceId === evidenceId && data.releaseId === releaseId;
      });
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
 * here because the storage boundary validates the row it read (including the differential evidence), not the DTO a
 * route will serialize; the rules are asserted by this function's tests on both boundaries.
 */
function readRecord(record: EvidenceRecord): GateEvaluation {
  const data = recordOf(record.data, "data");
  const storedDecision = memberOf(DECISIONS, stringOf(data, "decision"));
  if (!storedDecision) throw unreadable(`unknown decision ${stringOf(data, "decision")}`);
  // The stored reason is checked for vocabulary here and for agreement with the gates below.
  if (!memberOf(VERDICT_REASONS, stringOf(data, "reason")))
    throw unreadable(`unknown verdict reason ${stringOf(data, "reason")}`);
  const counts = recordOf(data.counts, "counts");
  const releaseId = stringOf(data, "releaseId");
  const checksVersion = stringOf(data, "checksVersion");
  const controlReleaseId = nullableStringOf(data, "controlReleaseId");
  const storedMode = memberOf(MODES, stringOf(data, "mode"));
  if (!storedMode) throw unreadable(`unknown mode ${stringOf(data, "mode")}`);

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
    if (status === "skipped") {
      // A skip must be attributable to *this* release: the key is `spec@releaseId@checksVersion`, and a skip is
      // only legal for a gate detection proved unchanged.
      if (change !== "unchanged") {
        throw unreadable(`gates[${gateKey}] is skipped but its change is ${change}`);
      }
      if (!skipKey?.endsWith(`@${releaseId}@${checksVersion}`)) {
        throw unreadable(
          `gates[${gateKey}].skipKey does not bind to this release and checks version`,
        );
      }
    }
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
  // A decision is about the whole catalogue. A subset row could omit a must-verify gate and launder its absence,
  // so the stored set is pinned to `RELEASE_GATES` rather than "whatever the writer listed".
  if (gates.length !== RELEASE_GATES.length || RELEASE_GATES.some((gate) => !seen.has(gate.key))) {
    throw unreadable("gates must carry exactly the release gate catalogue");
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

  // The evidence and the gates it produced are one claim: a stored pass whose own diff counts a regression is the
  // exact upgrade this lane exists to make unrepresentable, so it is refused rather than echoed. The re-derivation
  // uses the **stored** gate checks and the record's own timestamp, not the live catalogue or today's clock: a
  // later catalogue edit or an allowlist that has since expired must not reinterpret a decision already made.
  const differential = parseStoredDifferential(data.differential);
  if ((storedMode === "differential") !== (differential !== null)) {
    throw unreadable(`mode ${storedMode} disagrees with the stored evidence`);
  }
  assertDifferentialAgrees(
    differential,
    { releaseId, checksVersion, controlReleaseId, gateKeys: gates.map((gate) => gate.gateKey) },
    gates,
    derived.decision,
    {
      asOf: record.recordedAt,
      checksFor: (gateKey) => gates.find((gate) => gate.gateKey === gateKey)?.checks ?? null,
    },
  );

  return {
    releaseId,
    checksVersion,
    controlReleaseId,
    mode: storedMode,
    dryRun: false,
    decision: derived.decision,
    // Derived, not echoed: a stored `pass` with a `skipped_gates` reason reading back as pass is the bug, and a
    // stored reason that disagrees with the gates would otherwise survive the decision check.
    reason: derived.reason,
    counts: derived.counts,
    blockedBy: derived.blockedBy,
    gates,
    skips,
    differential,
    evidenceId: record.id,
  };
}

/**
 * The differential evidence must support the gate rows it was stored with.
 *
 * This is not a second derivation of the verdict - `deriveReleaseDecision` owns that. It is the storage
 * invariant: evidence that names another release, or fails a gate whose row says `pass`, cannot be the evidence
 * for this decision. Without it a row could be edited so its diff shows a regression while its verdict still says
 * `pass`, and the promotion path would cite a decision that does not exist.
 */
function assertDifferentialAgrees(
  evidence: DifferentialEvidence | null,
  view: DifferentialPlanView,
  gates: readonly GateEvaluationRow[],
  decision: ReleaseGateDecision,
  options: DifferentialDerivationOptions = {},
): void {
  if (!evidence) return;

  if (evidence.diff) {
    if (evidence.diff.candidateReleaseId !== view.releaseId) {
      throw unreadable("the stored diff compares a different candidate release");
    }
    if (
      view.controlReleaseId === null ||
      view.controlReleaseId === view.releaseId ||
      evidence.diff.controlReleaseId !== view.controlReleaseId
    ) {
      throw unreadable("the stored diff compares a different control release");
    }
    if (evidence.diff.checksVersion !== view.checksVersion) {
      throw unreadable("the stored diff was produced against a different checks version");
    }
  }

  for (const outcome of deriveDifferentialOutcomes(view, evidence, options)) {
    const gate = gates.find((entry) => entry.gateKey === outcome.gateKey);
    if (!gate) {
      throw unreadable(
        `differential evidence names ${outcome.gateKey}, which the decision does not carry`,
      );
    }
    if (outcome.status === "fail" && gate.status !== "fail") {
      throw unreadable(
        `differential evidence fails ${outcome.gateKey} but the stored gate is ${gate.status}`,
      );
    }
    // Symmetric: a row that says `pass` for a family whose evidence is not passing is the same lie as the inverse.
    // (A skipped/unverified row with passing evidence is legal: the plan's skip outranks an unattributable pass.)
    if (outcome.status !== "pass" && gate.status === "pass") {
      throw unreadable(
        `differential evidence does not pass ${outcome.gateKey} but the stored gate says pass`,
      );
    }
    // The failing checks the evidence derives must be named by the stored row. This also proves the derivation
    // used the **stored** checks: a live-catalogue id the row does not carry is a mismatch.
    if (outcome.failingCheckIds.length > 0) {
      const storedIds = new Set(gate.failingCheckIds);
      const missing = outcome.failingCheckIds.filter((checkId) => !storedIds.has(checkId));
      if (missing.length > 0) {
        throw unreadable(
          `differential evidence fails checks the stored ${outcome.gateKey} gate does not name: ${missing.join(", ")}`,
        );
      }
    }
    if (decision === "pass" && outcome.status !== "pass") {
      throw unreadable(`a stored pass carries a non-passing ${outcome.gateKey} result`);
    }
  }
}

/**
 * The writer/reader contract in one place: a row is appended only if reading it back would succeed.
 *
 * `record` calls this **before** `appendRecord`. Evidence is append-only; a row the reader refuses would make
 * every later read and promotion of that release throw, so a bad writer must fail without writing anything.
 */
function assertPersistable(evaluation: GateEvaluation): void {
  const stored = evaluation.differential
    ? parseStoredDifferential(JSON.parse(JSON.stringify(evaluation.differential)))
    : null;
  assertDifferentialAgrees(
    stored,
    {
      releaseId: evaluation.releaseId,
      checksVersion: evaluation.checksVersion,
      controlReleaseId: evaluation.controlReleaseId,
      gateKeys: evaluation.gates.map((gate) => gate.gateKey),
    },
    evaluation.gates,
    evaluation.decision,
    {
      checksFor: (gateKey) =>
        evaluation.gates.find((gate) => gate.gateKey === gateKey)?.checks ?? null,
    },
  );
  if ((evaluation.mode === "differential") !== (stored !== null)) {
    throw unreadable(`mode ${evaluation.mode} disagrees with the composed evidence`);
  }
}

/**
 * The promotion gate: the release's **newest** decision governs whether it may move.
 *
 * Newest-first, and the first decision is the one that counts:
 *
 *  - **`pass`** → certify. A clean verification of this release is the only thing that needs no acknowledgement.
 *  - **`block`** → refuse, citing the blocked gates and failing checks.
 *  - **`unverified`** → refuse unless there is a recorded acknowledgement of **that exact decision**. A later
 *    no-evidence run cannot ride an older pass, and a stale acknowledgement cannot certify a newer gap.
 *    Must-verify gates are already `fail` by then, so a migration/contract boundary can never be acknowledged.
 *  - **no decision** → a platform release is refused (`no_decision`); a tenant release is not (E1's platform route
 *    never records one for a tenant release).
 *  - **window exhausted** with an unverified newest → refuse. The bound is a reading limit, but a full window can
 *    hide an older decision; failing closed is the only safe reading.
 *
 * A tenant release with no decision is not refused for the same reason as before: "no differential was run" is not
 * "the differential failed".
 */
export type PromotionGateOptions = {
  /** The org that owns platform releases; a missing decision for one is refused. */
  readonly platformOrgId?: string | null;
  /** How many decisions may be scanned before the window is treated as exhausted (fail closed). */
  readonly historyLimit?: number;
};

export function createPromotionGate(
  gate: ReleaseGateService,
  options: PromotionGateOptions = {},
): ReleasePromotionGate {
  const limit = options.historyLimit ?? 100;
  const platformOrgId = options.platformOrgId?.trim() || null;

  return async ({ releaseOrgId, releaseId }) => {
    const isPlatform = platformOrgId !== null && releaseOrgId === platformOrgId;
    const history = await gate.history(releaseOrgId, releaseId, limit);
    const newest = history[0];

    if (!newest) {
      if (isPlatform) {
        throw new ConflictError(`Platform release ${releaseId} has no recorded gate decision`, {
          releaseId,
          reason: "no_decision",
        });
      }
      return null;
    }

    if (newest.decision === "pass") return { evidenceId: newest.evidenceId };

    if (newest.decision === "block") {
      const failingCheckIds = newest.differential
        ? differentialFailureCheckIds(newest.differential)
        : [];
      throw new ConflictError(`Release ${releaseId} has a blocking gate decision`, {
        releaseId,
        decision: newest.decision,
        reason: newest.reason,
        blockedBy: [...newest.blockedBy],
        ...(failingCheckIds.length > 0 ? { failingCheckIds } : {}),
        evidenceId: newest.evidenceId,
      });
    }

    // The newest decision is `unverified`. A bounded window that is already full may hide an older decision, so
    // even a valid acknowledgement cannot certify it: the scan must have seen the whole history to trust it.
    if (history.length >= limit) {
      throw new ConflictError(
        `Release ${releaseId} has no decision that can certify a promotion within the ${limit}-decision window`,
        { releaseId, reason: "history_exhausted" },
      );
    }

    if (
      newest.evidenceId &&
      (await gate.hasAcknowledgement(releaseOrgId, releaseId, newest.evidenceId))
    ) {
      return { evidenceId: newest.evidenceId };
    }

    throw new ConflictError(
      `Release ${releaseId} is unverified and has no recorded acknowledgement`,
      {
        releaseId,
        decision: "unverified",
        evidenceId: newest.evidenceId,
        reason: "unverified_without_acknowledgement",
      },
    );
  };
}
