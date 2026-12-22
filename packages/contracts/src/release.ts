import { z } from "zod";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/**
 * Releases, environments, channels and the tenant pointer (CON-01).
 *
 * A release is the deployable unit: a platform version, a checks version, and the artifacts that were built. The domain declares
 * these with `Date` fields; the wire carries ISO strings, and the schemas are the projection both sides agree on.
 */
export const releaseArtifactKindSchema = z.enum([
  "client_bundle",
  "server_image",
  "worker_image",
  "migration_set",
  "config",
]);

export const releaseArtifactDtoSchema = z.object({
  id: z.string(),
  releaseId: z.string(),
  kind: releaseArtifactKindSchema,
  ref: z.string(),
  digest: z.string().min(8),
  createdAt: z.string(),
});

export const releaseDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  platformVersion: z.string(),
  checksVersion: z.string(),
  state: z.enum(["building", "ready", "retired"]),
  /**
   * D16: the release is the explicit contract step of an expand/contract migration sequence and may
   * therefore carry destructive DDL. False (the default) blocks destructive migration sets at promotion.
   */
  contractRelease: z.boolean(),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  artifacts: z.array(releaseArtifactDtoSchema),
});

/** One page of releases, newest first (`createdAt DESC, id DESC`). */
export const releasesPageSchema = cursorPageSchema(releaseDtoSchema);
export const releaseListQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
);

export type ReleaseDto = z.infer<typeof releaseDtoSchema>;
export type ReleaseArtifactDto = z.infer<typeof releaseArtifactDtoSchema>;

export const releaseArtifactInputSchema = z.object({
  kind: releaseArtifactKindSchema,
  ref: z.string().min(1),
  digest: z.string().min(8),
});

/**
 * `POST /api/releases` body. `contractRelease` defaults to false, so an omitted flag can never
 * silently authorise a destructive migration set; only the explicit `true` is the contract release.
 */
export const releaseCreateRequestSchema = z.object({
  platformVersion: z.string().min(1),
  checksVersion: z.string().min(1),
  artifacts: z.array(releaseArtifactInputSchema).min(1),
  contractRelease: z.boolean().optional().default(false),
});

export type ReleaseCreateRequest = z.infer<typeof releaseCreateRequestSchema>;

export const releaseEnvironmentDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  name: z.string(),
  activeReleaseId: z.string().nullable(),
  previousReleaseId: z.string().nullable(),
  updatedBy: z.string(),
  updatedAt: z.string(),
});

/** One page of environments, ordered by name. */
export const releaseEnvironmentsPageSchema = cursorPageSchema(releaseEnvironmentDtoSchema);
export const releaseEnvironmentListQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
);

export const releaseChannelDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  channel: z.string(),
  releaseId: z.string(),
  previousReleaseId: z.string().nullable(),
  updatedBy: z.string(),
  updatedAt: z.string(),
});

/** One page of channels, ordered by channel name. */
export const releaseChannelsPageSchema = cursorPageSchema(releaseChannelDtoSchema);
export const releaseChannelListQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
);

/**
 * The tenant's current pointer; null when the tenant has never been promoted.
 *
 * Mirrors `mapPointer` exactly: keyed by `orgId` (the table's primary key), carries `updatedAt`, and `channel` is nullable but
 * always present.
 */
export const tenantReleasePointerDtoSchema = z.object({
  orgId: z.string(),
  releaseId: z.string(),
  releaseOrgId: z.string(),
  previousReleaseId: z.string().nullable(),
  previousReleaseOrgId: z.string().nullable(),
  channel: z.string().nullable(),
  updatedBy: z.string(),
  updatedAt: z.string(),
});

export const releasePruneResultDtoSchema = z.object({ deleted: z.array(z.string()) });

/** One org's outcome in a deployment wave. */
export const releaseDeployRowDtoSchema = z.object({
  orgId: z.string(),
  status: z.enum(["eligible", "promoted", "skipped", "failed"]),
  reason: z.string().optional(),
  error: z.string().optional(),
  /** The gate refusal behind a failed move, carried into the wave row instead of only the message. */
  blockedBy: z.array(z.string()).optional(),
  failingCheckIds: z.array(z.string()).optional(),
});

export const releaseDeployResultDtoSchema = z.object({
  releaseId: z.string(),
  dryRun: z.boolean(),
  summary: z.object({
    promoted: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    eligible: z.number().int().nonnegative(),
  }),
  results: z.array(releaseDeployRowDtoSchema),
});

export type ReleaseDeployResultDto = z.infer<typeof releaseDeployResultDtoSchema>;

/**
 * One gate in a release-gate decision (RFC-RELEASE-GATE §3/§5).
 *
 * `change` is what change detection found about the release unit; `status` is what happened to the gate. They are
 * separate because `skipped` is only legal for a gate that is `required` and `unchanged` — the pair is what makes
 * a skip auditable instead of an absence.
 */
export const releaseGateChangeDtoSchema = z
  .object({
    gateKey: z.string(),
    required: z.boolean(),
    status: z.enum(["pass", "fail", "unverified", "skipped", "not_required"]),
    change: z.enum(["changed", "unchanged", "unknown"]),
    /** Why the gate is in this state, e.g. `unchanged_since_control`, `input_changed`, `not_run`. */
    reason: z.string(),
    checks: z.array(z.string()),
    /** `specHash@releaseId@checksVersion` for a skipped gate; null otherwise. */
    skipKey: z.string().nullable(),
    /** The release the comparison was made against. */
    basisReleaseId: z.string().nullable(),
    failingCheckIds: z.array(z.string()),
  })
  .superRefine((gate, ctx) => {
    // The one shape a skip may not take: a skip without its key is an unattributable claim, which is the silent
    // skip this contract exists to make unrepresentable.
    if (gate.status === "skipped" && !gate.skipKey) {
      ctx.addIssue({
        code: "custom",
        path: ["skipKey"],
        message: "a skipped gate must carry its skip key",
      });
    }
  });

export type ReleaseGateChangeDto = z.infer<typeof releaseGateChangeDtoSchema>;

/**
 * The differential protocol's four result shapes (RFC-RELEASE-GATE §4/§9/§10).
 *
 * These are **evidence**, not a verdict: the gate derives `pass`/`block`/`unverified` from them. The wire carries
 * them because a check runner is a separate process from the gate (RFC §5 rule 5: "the gate is not the checks"),
 * so the run endpoint accepts what the checks observed and the read endpoint returns what was recorded.
 *
 * Two rules are encoded here rather than left to prose:
 *
 *  - a `DiffSummary`'s `counts` are **derived from its samples**, so a producer cannot state totals that disagree
 *    with the evidence it sent (the transform ignores any counts supplied and recomputes them);
 *  - a check family that is present is non-empty and has one result per `checkId`; absence is the only way to say
 *    "this family was not run", which keeps "not run" distinct from "ran and found nothing".
 */
export const differentialCheckStatusSchema = z.enum(["pass", "fail", "unverified"]);

export const diffClassificationSchema = z.enum([
  "identical",
  "expected",
  "regression",
  "unverifiable",
]);

export const diffFieldSchema = z.enum([
  "status",
  "title",
  "body",
  "nodes",
  "overflow",
  "console",
  "a11y",
]);

export const diffSampleSchema = z.object({
  tenantId: z.string().min(1).max(500),
  route: z.string().min(1).max(500),
  width: z.number().int().positive().max(10_000),
  classification: diffClassificationSchema,
  differences: z
    .array(
      z.object({
        field: diffFieldSchema,
        control: z.string().max(2_000),
        candidate: z.string().max(2_000),
      }),
    )
    .max(50),
});

export type DiffSampleDto = z.infer<typeof diffSampleSchema>;

export const diffCountsSchema = z.object({
  identical: z.number().int().nonnegative(),
  expected: z.number().int().nonnegative(),
  regression: z.number().int().nonnegative(),
  unverifiable: z.number().int().nonnegative(),
});

export type DiffCountsDto = z.infer<typeof diffCountsSchema>;

/**
 * The candidate-vs-control summary.
 *
 * `counts` is recomputed from `samples` on parse, so a caller may omit it and a caller that sends one cannot make
 * it disagree. The refinement refuses duplicate samples and a self-comparison, requires an allowlist whenever a
 * sample is `expected` (and requires each expected sample to say what changed), and bounds the envelope: one
 * tenant x route x width is one observation, and counting it twice would inflate `identical` into a pass that
 * covers less than it claims.
 */
export const diffSummarySchema = z
  .object({
    controlReleaseId: z.string().min(1),
    candidateReleaseId: z.string().min(1),
    checksVersion: z.string().min(1),
    allowlistVersion: z.string().max(200).nullable(),
    allowlistExpiresAt: z.string().max(200).nullable(),
    samples: z.array(diffSampleSchema).min(1).max(500),
  })
  .superRefine((diff, ctx) => {
    if (diff.controlReleaseId === diff.candidateReleaseId) {
      ctx.addIssue({
        code: "custom",
        path: ["controlReleaseId"],
        message: "a diff cannot compare a release with itself",
      });
    }
    const seen = new Set<string>();
    for (const sample of diff.samples) {
      const key = `${sample.tenantId}|${sample.route}|${sample.width}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["samples"],
          message: `duplicate sample ${key}`,
        });
      }
      seen.add(key);
    }
    const expected = diff.samples.filter((sample) => sample.classification === "expected");
    if (expected.length > 0) {
      if (!diff.allowlistVersion) {
        ctx.addIssue({
          code: "custom",
          path: ["allowlistVersion"],
          message: "an expected sample requires a reviewed allowlist version",
        });
      }
      if (!diff.allowlistExpiresAt) {
        ctx.addIssue({
          code: "custom",
          path: ["allowlistExpiresAt"],
          message: "an expected sample requires an allowlist expiry",
        });
      }
      if (expected.some((sample) => sample.differences.length === 0)) {
        ctx.addIssue({
          code: "custom",
          path: ["samples"],
          message: "an expected sample must record what changed",
        });
      }
    }
  })
  .transform((diff) => {
    const counts = { identical: 0, expected: 0, regression: 0, unverifiable: 0 };
    for (const sample of diff.samples) counts[sample.classification] += 1;
    return { ...diff, counts };
  });

export type DiffSummaryDto = z.infer<typeof diffSummarySchema>;

/** One check family result, with the check id the gate catalogue declares (e.g. `contract.events`). */
export const contractResultSchema = z
  .object({
    checkId: z.string().min(1).max(200),
    status: differentialCheckStatusSchema,
    detail: z.string().max(2_000),
    subjects: z.array(z.string().min(1).max(500)).max(100).default([]),
  })
  .superRefine((result, ctx) => {
    if (result.status !== "pass" && result.detail.trim() === "") {
      ctx.addIssue({
        code: "custom",
        path: ["detail"],
        message: "a non-passing check must say what happened",
      });
    }
  });

export type ContractResultDto = z.infer<typeof contractResultSchema>;

export const dataCheckResultSchema = z
  .object({
    checkId: z.string().min(1).max(200),
    status: differentialCheckStatusSchema,
    detail: z.string().max(2_000),
    rowsBefore: z.number().int().nonnegative().nullable().default(null),
    rowsAfter: z.number().int().nonnegative().nullable().default(null),
  })
  .superRefine((result, ctx) => {
    if (result.status !== "pass" && result.detail.trim() === "") {
      ctx.addIssue({
        code: "custom",
        path: ["detail"],
        message: "a non-passing check must say what happened",
      });
    }
  });

export type DataCheckResultDto = z.infer<typeof dataCheckResultSchema>;

export const conformanceResultSchema = z
  .object({
    checkId: z.string().min(1).max(200),
    status: differentialCheckStatusSchema,
    detail: z.string().max(2_000),
  })
  .superRefine((result, ctx) => {
    if (result.status !== "pass" && result.detail.trim() === "") {
      ctx.addIssue({
        code: "custom",
        path: ["detail"],
        message: "a non-passing check must say what happened",
      });
    }
  });

export type ConformanceResultDto = z.infer<typeof conformanceResultSchema>;

function uniqueCheckIds(
  results: readonly { checkId: string }[],
  family: string,
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  for (const result of results) {
    if (seen.has(result.checkId)) {
      ctx.addIssue({
        code: "custom",
        path: [family],
        message: `${family} repeats check ${result.checkId}`,
      });
    }
    seen.add(result.checkId);
  }
}

/**
 * The four families as the gate receives them.
 *
 * Every family is optional because absence is meaningful ("the run did not report it" -> the gate stays
 * unverified). A family that is present must carry at least one result: an empty array is not "nothing to report",
 * it is a malformed envelope, and treating it as run-and-clean would be the vacuous pass §5 forbids.
 */
export const differentialEvidenceSchema = z
  .object({
    diff: diffSummarySchema.optional(),
    contracts: z.array(contractResultSchema).min(1).optional(),
    data: z.array(dataCheckResultSchema).min(1).optional(),
    environment: z.array(conformanceResultSchema).min(1).optional(),
  })
  .superRefine((evidence, ctx) => {
    if (!evidence.diff && !evidence.contracts && !evidence.data && !evidence.environment) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message: "differential evidence must carry at least one family",
      });
    }
    if (evidence.contracts) uniqueCheckIds(evidence.contracts, "contracts", ctx);
    if (evidence.data) uniqueCheckIds(evidence.data, "data", ctx);
    if (evidence.environment) uniqueCheckIds(evidence.environment, "environment", ctx);
  });

export type DifferentialEvidenceDto = z.infer<typeof differentialEvidenceSchema>;

/**
 * The differential run request: which basis to compare against, whether to record, and what the checks observed.
 *
 * It deliberately cannot carry a `decision`: `pass` is derived (§5 rule 4). When no family is supplied the request
 * is a plan-only rehearsal - detection still reports what would run and what is skipped by key.
 */
export const differentialRunRequestSchema = z.object({
  controlReleaseId: z.string().min(1).optional(),
  dryRun: z.boolean().optional().default(false),
  diff: diffSummarySchema.optional(),
  contracts: z.array(contractResultSchema).min(1).optional(),
  data: z.array(dataCheckResultSchema).min(1).optional(),
  environment: z.array(conformanceResultSchema).min(1).optional(),
});

export type DifferentialRunRequestDto = z.infer<typeof differentialRunRequestSchema>;

/** Which gate each family speaks for, mirroring `DIFFERENTIAL_FAMILY_GATE` in the release domain. */
const DIFFERENTIAL_FAMILY_GATES = {
  diff: "differential",
  contracts: "contracts",
  data: "migration",
  environment: "environment",
} as const;

/** The fold's five reasons. Typed, so a reader can switch on it and a writer cannot invent one. */
export const releaseGateVerdictReasonSchema = z.enum([
  "verified",
  "failing_gates",
  "skipped_gates",
  "unverified_gates",
  "no_required_gates",
]);

export type ReleaseGateVerdictReasonDto = z.infer<typeof releaseGateVerdictReasonSchema>;

/**
 * The release gate decision: one verdict, the counts side by side, and every skip with its key and reason.
 *
 * `verified` and `unverified` are reported together on purpose (§3): a skipped gate is unverified, never pass, so a
 * caller that only reads `decision` must still be able to see how much of the release was actually checked.
 *
 * The refinement is the point of the contract, not decoration: it makes a `pass` that coexists with a skipped,
 * unverified or failed gate unrepresentable on the wire, requires a `pass` to have actually verified something (§5
 * rule 4 / §11 P1: no vacuous pass), refuses duplicate gate keys, and keeps `counts`/`blockedBy` derived from
 * `gates` instead of independently assertable. A caller cannot send a shape the fold could never produce.
 */
export const releaseGateDecisionDtoSchema = z
  .object({
    releaseId: z.string(),
    checksVersion: z.string(),
    controlReleaseId: z.string().nullable(),
    /** `differential` exactly when evidence was composed; the two must agree with `differential` below. */
    mode: z.enum(["gate", "differential"]),
    /**
     * The evidence this decision composed. `null` when the decision was made without a differential run; a
     * present envelope must support the gate rows (checked below), so a `pass` beside a regression is refused.
     */
    differential: differentialEvidenceSchema.nullable(),
    /** True when this response is a plan: nothing was written to Evidence. */
    dryRun: z.boolean(),
    decision: z.enum(["pass", "block", "unverified"]),
    reason: releaseGateVerdictReasonSchema,
    counts: z.object({
      verified: z.number().int().nonnegative(),
      unverified: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      skipped: z.number().int().nonnegative(),
      notRequired: z.number().int().nonnegative(),
    }),
    blockedBy: z.array(z.string()),
    gates: z.array(releaseGateChangeDtoSchema),
    skips: z.array(
      z.object({
        gateKey: z.string(),
        skipKey: z.string(),
        reason: z.string(),
        basisReleaseId: z.string().nullable(),
      }),
    ),
    evidenceId: z.string().nullable(),
  })
  .superRefine((decision, ctx) => {
    const byStatus = (status: ReleaseGateChangeDto["status"]) =>
      decision.gates.filter((gate) => gate.status === status).length;
    const skipped = decision.gates.filter((gate) => gate.status === "skipped");
    const failed = decision.gates.filter((gate) => gate.status === "fail");

    const expected = {
      verified: byStatus("pass"),
      unverified: byStatus("skipped") + byStatus("unverified"),
      failed: failed.length,
      skipped: skipped.length,
      notRequired: byStatus("not_required"),
    };
    for (const key of Object.keys(expected) as Array<keyof typeof expected>) {
      if (decision.counts[key] !== expected[key]) {
        ctx.addIssue({
          code: "custom",
          path: ["counts", key],
          message: `counts.${key} must be derived from gates (expected ${expected[key]})`,
        });
      }
    }

    // One row per gate: two rows for one key make `counts` and the fold ambiguous.
    const keys = new Set<string>();
    for (const gate of decision.gates) {
      if (keys.has(gate.gateKey)) {
        ctx.addIssue({
          code: "custom",
          path: ["gates"],
          message: `duplicate gate ${gate.gateKey}`,
        });
      }
      keys.add(gate.gateKey);
    }

    if (decision.skips.length !== skipped.length) {
      ctx.addIssue({
        code: "custom",
        path: ["skips"],
        message: "skips must list exactly the gates whose status is skipped",
      });
    }
    for (const skip of decision.skips) {
      if (!skipped.some((gate) => gate.gateKey === skip.gateKey)) {
        ctx.addIssue({
          code: "custom",
          path: ["skips"],
          message: `skips names ${skip.gateKey}, which is not a skipped gate`,
        });
      }
    }

    // `blockedBy` is the failure list exactly: it names the failed gates and nothing else, and it is non-empty
    // exactly when the decision is a block.
    const expectedBlockers = failed.map((gate) => gate.gateKey).sort();
    const actualBlockers = [...decision.blockedBy].sort();
    if (
      expectedBlockers.length !== actualBlockers.length ||
      expectedBlockers.some((gateKey, index) => gateKey !== actualBlockers[index])
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["blockedBy"],
        message: "blockedBy must equal the failed gate keys",
      });
    }
    const isBlock = decision.decision === "block";
    const hasBlockers = actualBlockers.length > 0;
    if (hasBlockers !== isBlock) {
      ctx.addIssue({
        code: "custom",
        path: ["blockedBy"],
        message: "blockedBy must be non-empty exactly when the decision is block",
      });
    }

    // `reason` is the fold's answer for that decision, not a free label: `pass` is only ever `verified`, `block`
    // only `failing_gates`, and `unverified` names one of the three ways a check was not verified.
    const reasonFits: Record<typeof decision.decision, readonly string[]> = {
      pass: ["verified"],
      block: ["failing_gates"],
      unverified: ["skipped_gates", "unverified_gates", "no_required_gates"],
    };
    if (!reasonFits[decision.decision].includes(decision.reason)) {
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: `reason ${decision.reason} cannot accompany decision ${decision.decision}`,
      });
    }

    if (decision.decision === "pass") {
      const notVerified = decision.gates.filter(
        (gate) => gate.status !== "pass" && gate.status !== "not_required",
      );
      if (notVerified.length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["decision"],
          message: "a pass may only carry gates that ran and passed (or were not required)",
        });
      }
      if (decision.skips.length > 0 || decision.counts.unverified > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["decision"],
          message: "a pass cannot carry skips or unverified counts",
        });
      }
      // §5 rule 4 / §11 P1: nothing required was verified, so nothing was earned.
      if (decision.counts.verified === 0 || byStatus("pass") === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["decision"],
          message: "a pass must have verified at least one gate",
        });
      }
    }

    /**
     * Differential evidence must actually support the gate rows it was composed into.
     *
     * The verdict is derived on the server, so these checks are not the derivation - they are what makes a payload
     * that disagrees with its own evidence unrepresentable: a diff that compares a different release, a regression
     * whose gate still says `pass`, and a `pass` that coexists with any failing or unverified observation.
     */
    const differential = decision.differential;
    if ((decision.mode === "differential") !== (differential !== null)) {
      ctx.addIssue({
        code: "custom",
        path: ["mode"],
        message: "mode must be differential exactly when evidence is present",
      });
    }
    if (!differential) return;

    if (differential.diff) {
      const diff = differential.diff;
      if (diff.candidateReleaseId !== decision.releaseId) {
        ctx.addIssue({
          code: "custom",
          path: ["differential", "diff", "candidateReleaseId"],
          message: "the diff must compare the decision's release",
        });
      }
      if (
        decision.controlReleaseId === null ||
        diff.controlReleaseId !== decision.controlReleaseId
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["differential", "diff", "controlReleaseId"],
          message: "the diff must compare the decision's control release",
        });
      }
      if (diff.checksVersion !== decision.checksVersion) {
        ctx.addIssue({
          code: "custom",
          path: ["differential", "diff", "checksVersion"],
          message: "the diff must use the decision's checks version",
        });
      }
    }

    const families: Array<{ gateKey: string; outcome: "pass" | "fail" | "unverified" }> = [];
    if (differential.diff) {
      families.push({
        gateKey: DIFFERENTIAL_FAMILY_GATES.diff,
        outcome:
          differential.diff.counts.regression > 0
            ? "fail"
            : differential.diff.counts.unverifiable > 0
              ? "unverified"
              : "pass",
      });
    }
    const familyOutcome = (
      results: readonly { status: "pass" | "fail" | "unverified" }[],
    ): "pass" | "fail" | "unverified" =>
      results.some((result) => result.status === "fail")
        ? "fail"
        : results.some((result) => result.status === "unverified")
          ? "unverified"
          : "pass";
    if (differential.contracts) {
      families.push({
        gateKey: DIFFERENTIAL_FAMILY_GATES.contracts,
        outcome: familyOutcome(differential.contracts),
      });
    }
    if (differential.data) {
      families.push({
        gateKey: DIFFERENTIAL_FAMILY_GATES.data,
        outcome: familyOutcome(differential.data),
      });
    }
    if (differential.environment) {
      families.push({
        gateKey: DIFFERENTIAL_FAMILY_GATES.environment,
        outcome: familyOutcome(differential.environment),
      });
    }

    for (const family of families) {
      const gate = decision.gates.find((entry) => entry.gateKey === family.gateKey);
      if (!gate) {
        ctx.addIssue({
          code: "custom",
          path: ["differential"],
          message: `differential evidence names ${family.gateKey}, which the decision does not carry`,
        });
        continue;
      }
      if (family.outcome === "fail" && gate.status !== "fail") {
        ctx.addIssue({
          code: "custom",
          path: ["differential"],
          message: `differential evidence fails ${family.gateKey} but its gate is ${gate.status}`,
        });
      }
    }

    if (decision.decision === "pass" && families.some((family) => family.outcome !== "pass")) {
      ctx.addIssue({
        code: "custom",
        path: ["decision"],
        message: "a pass cannot carry a failing or unverified differential result",
      });
    }
  });

export type ReleaseGateDecisionDto = z.infer<typeof releaseGateDecisionDtoSchema>;

/**
 * One recorded acknowledgement of an `unverified` gate decision (RFC §5: promotion may proceed only with one).
 *
 * It names the decision it accepts by evidence id, so an acknowledgement cannot drift onto a later decision, and
 * it carries the actor and reason the audit needs. A `block` is never acknowledgeable.
 */
export const gateAcknowledgementSchema = z.object({
  releaseId: z.string(),
  evidenceId: z.string(),
  checksVersion: z.string(),
  reason: z.string(),
  actor: z.string(),
  acknowledgedAt: z.string(),
});

export type GateAcknowledgementDto = z.infer<typeof gateAcknowledgementSchema>;

export const gateAcknowledgeRequestSchema = z.object({
  /** The decision being acknowledged; a decision recorded in between must not be signed by accident. */
  evidenceId: z.string().min(1),
  reason: z.string().min(1).max(2_000),
});

export type GateAcknowledgeRequestDto = z.infer<typeof gateAcknowledgeRequestSchema>;

/** The platform release API, as descriptors. */
export const releaseRouteTable = {
  create: {
    method: "POST",
    path: "/api/releases",
    request: releaseCreateRequestSchema,
    response: releaseDtoSchema,
  },
  list: {
    method: "GET",
    path: "/api/releases",
    query: releaseListQuerySchema,
    response: releasesPageSchema,
  },
  prune: {
    method: "POST",
    path: "/api/releases/prune",
    response: releasePruneResultDtoSchema,
  },
  deploy: {
    method: "POST",
    path: "/api/releases/:id/rollout",
    response: releaseDeployResultDtoSchema,
  },
  releaseGate: {
    method: "POST",
    path: "/api/releases/:id/gate",
    response: releaseGateDecisionDtoSchema,
  },
  releaseGateDecision: {
    method: "GET",
    path: "/api/releases/:id/gate",
    response: releaseGateDecisionDtoSchema,
  },
  /**
   * The differential run. `request` travels on the descriptor because the contracts barrel is a hot file: the
   * route parses its body from the same object that describes the route, so the shape has one declaration.
   */
  releaseDifferential: {
    method: "POST",
    path: "/api/releases/:id/differential",
    request: differentialRunRequestSchema,
    response: releaseGateDecisionDtoSchema,
  },
  releaseDifferentialRead: {
    method: "GET",
    path: "/api/releases/:id/differential",
    response: releaseGateDecisionDtoSchema,
  },
  /** Acknowledge an `unverified` decision so a promotion may proceed (a `block` can never be acknowledged). */
  releaseGateAcknowledge: {
    method: "POST",
    path: "/api/releases/:id/gate/acknowledge",
    request: gateAcknowledgeRequestSchema,
    response: gateAcknowledgementSchema,
  },
  pointer: {
    method: "GET",
    path: "/api/releases/pointer",
    response: tenantReleasePointerDtoSchema.nullable(),
  },
  pointerRollback: {
    method: "POST",
    path: "/api/releases/pointer/rollback",
    response: tenantReleasePointerDtoSchema,
  },
  pointerClearChannel: {
    method: "DELETE",
    path: "/api/releases/pointer/channel",
    response: tenantReleasePointerDtoSchema,
  },
  channels: {
    method: "GET",
    path: "/api/releases/channels",
    query: releaseChannelListQuerySchema,
    response: releaseChannelsPageSchema,
  },
  pointerAssignChannel: {
    method: "POST",
    path: "/api/releases/pointer/channel",
    response: tenantReleasePointerDtoSchema,
  },
  pointerPromote: {
    method: "POST",
    path: "/api/releases/:id/promote",
    response: tenantReleasePointerDtoSchema,
  },
  channelActivate: {
    method: "POST",
    path: "/api/releases/channels/:channel/activate",
    response: releaseChannelDtoSchema,
  },
  channelRollback: {
    method: "POST",
    path: "/api/releases/channels/:channel/rollback",
    response: releaseChannelDtoSchema,
  },
  environmentRollback: {
    method: "POST",
    path: "/api/releases/environments/:name/rollback",
    response: releaseEnvironmentDtoSchema,
  },
  environmentPreview: {
    method: "POST",
    path: "/api/releases/:id/preview",
    response: releaseEnvironmentDtoSchema,
  },
  environmentActivate: {
    method: "POST",
    path: "/api/releases/:id/activate",
    response: releaseEnvironmentDtoSchema,
  },
  environments: {
    method: "GET",
    path: "/api/releases/environments",
    query: releaseEnvironmentListQuerySchema,
    response: releaseEnvironmentsPageSchema,
  },
  markReady: {
    method: "POST",
    path: "/api/releases/:id/ready",
    response: releaseDtoSchema,
  },
  get: {
    method: "GET",
    path: "/api/releases/:id",
    response: releaseDtoSchema,
  },
} as const satisfies Record<
  string,
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    response: z.ZodTypeAny;
    query?: z.ZodTypeAny;
    /**
     * Optional body descriptor. The differential run is the first release route whose request is part of the
     * contract rather than a local route schema, because its body *is* the four result shapes.
     */
    request?: z.ZodTypeAny;
  }
>;
