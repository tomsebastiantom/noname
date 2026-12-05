import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import type { EvidenceService } from "../evidence/ports";

/**
 * Gate verdict lookup — roadmap step 5.
 *
 * A wave may only promote a tenant whose *own* verification passed. Without this the rollout could move a tenant
 * that failed its checks, because eligibility only knew the catalog and the lifecycle status.
 *
 * The verdict is derived from the eval gate sink (`platform.eval.run` evidence records), never re-computed here:
 *
 *   missing     — no decision recorded for this tenant
 *   block       — the last decision was `blocked`
 *   unverified  — a pass, but from a different checks catalogue, or one that left required checks unverified
 *   pass        — a clean pass against the requested catalogue
 */
export type GateVerdictStatus = "pass" | "block" | "unverified" | "missing";

export type GateVerdict = {
  status: GateVerdictStatus;
  runId?: string;
  checksVersion?: string;
  recordedAt?: string;
  /** Why the verdict is not a clean pass; absent for `pass`. */
  reason?:
    | "no_decision"
    | "checks_version_mismatch"
    | "unverified_checks"
    | "unverified_decision"
    | "skipped_gates"
    | "blocked";
};

export type VerdictInput = {
  orgId: string;
  /** The release's checks catalogue. A pass against a different catalogue is not a pass for this release. */
  checksVersion?: string | null;
};

export type VerdictAck = {
  orgId: string;
  releaseId: string;
  checksVersion?: string;
  reason: string;
  actorId: string;
};

export interface GateVerdictService {
  lookup(input: VerdictInput): Promise<GateVerdict>;
  /**
   * Record that an operator saw an `unverified` verdict and accepted the gap.
   *
   * This is deliberately **not** a promotion path: the verdict stays `unverified` and a wave still skips the tenant.
   * The acknowledgement is evidence — who accepted which gap, for which release, against which checks catalogue —
   * so the decision is attributable afterwards instead of living in a chat log. Turning `unverified` into `pass`
   * would quietly delete the fail-closed rule from D9.
   */
  acknowledge(input: VerdictAck): Promise<{ recorded: true }>;
}

type EvalRunData = {
  decision?: "pass" | "blocked" | "unverified";
  checksVersion?: string;
  counts?: { unverified?: number };
  /**
   * Gate keys (or checks) this decision skipped. RFC-RELEASE-GATE §3: "A skipped check is `unverified`, never
   * `pass`" — so a record that names skips can never be read as a clean pass, whatever its `decision` field says.
   */
  skips?: unknown;
};

const EVAL_RUN_TYPE = "platform.eval.run";

export function createGateVerdictService(evidence?: EvidenceService): GateVerdictService {
  return {
    async acknowledge(input) {
      if (!evidence)
        throw new ServiceUnavailableError("evidence service is required to acknowledge a verdict");
      await evidence.audit({
        orgId: input.orgId,
        action: "platform.verdict.acknowledged",
        actorType: "user",
        actorId: input.actorId,
        subjectType: "release",
        subjectId: input.releaseId,
        reason: input.reason,
        metadata: { ...(input.checksVersion ? { checksVersion: input.checksVersion } : {}) },
      });
      return { recorded: true };
    },

    async lookup({ orgId, checksVersion }) {
      if (!evidence) return { status: "missing", reason: "no_decision" };

      const rows = await evidence.listRecords({ orgId, type: EVAL_RUN_TYPE, limit: 5 });
      const latest = rows[0];
      if (!latest) return { status: "missing", reason: "no_decision" };

      const data = (latest.data ?? {}) as EvalRunData;
      const verdictRun = data.checksVersion ?? undefined;

      if (data.decision === "blocked") {
        return {
          status: "block",
          reason: "blocked",
          runId: latest.correlationId ?? latest.id,
          ...(verdictRun ? { checksVersion: verdictRun } : {}),
          recordedAt: latest.recordedAt?.toISOString?.() ?? undefined,
        };
      }

      // A pass only counts for the catalogue the release ships with. Otherwise the tenant was verified against
      // different checks and the answer is "unverified", not "pass".
      if (checksVersion && verdictRun && checksVersion !== verdictRun) {
        return {
          status: "unverified",
          reason: "checks_version_mismatch",
          runId: latest.correlationId ?? latest.id,
          checksVersion: verdictRun,
          recordedAt: latest.recordedAt?.toISOString?.() ?? undefined,
        };
      }

      // A decision that already says `unverified` is not upgraded by this lookup: the release gate's three-valued
      // vocabulary reaches the wave through the same door as the eval sink's two-valued one.
      if (data.decision === "unverified") {
        return {
          status: "unverified",
          reason: "unverified_decision",
          runId: latest.correlationId ?? latest.id,
          ...(verdictRun ? { checksVersion: verdictRun } : {}),
          recordedAt: latest.recordedAt?.toISOString?.() ?? undefined,
        };
      }

      // Skipped gates are the fail-open this RFC names: a skip is "we did not verify this", so it can only make the
      // verdict weaker. Read before the pass branch, so no shape of record turns a skip into a green tenant.
      if (Array.isArray(data.skips) && data.skips.length > 0) {
        return {
          status: "unverified",
          reason: "skipped_gates",
          runId: latest.correlationId ?? latest.id,
          ...(verdictRun ? { checksVersion: verdictRun } : {}),
          recordedAt: latest.recordedAt?.toISOString?.() ?? undefined,
        };
      }

      if ((data.counts?.unverified ?? 0) > 0) {
        return {
          status: "unverified",
          reason: "unverified_checks",
          runId: latest.correlationId ?? latest.id,
          ...(verdictRun ? { checksVersion: verdictRun } : {}),
          recordedAt: latest.recordedAt?.toISOString?.() ?? undefined,
        };
      }

      return {
        status: "pass",
        runId: latest.correlationId ?? latest.id,
        ...(verdictRun ? { checksVersion: verdictRun } : {}),
        recordedAt: latest.recordedAt?.toISOString?.() ?? undefined,
      };
    },
  };
}
