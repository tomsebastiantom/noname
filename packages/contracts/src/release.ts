import { z } from "zod";

/**
 * Releases, environments, channels and the tenant pointer (CON-01).
 *
 * A release is the deployable unit: a platform version, a checks version, and the artifacts that were built. The domain declares
 * these with `Date` fields; the wire carries ISO strings, and the schemas are the projection both sides agree on.
 */
export const releaseArtifactDtoSchema = z.object({
  id: z.string(),
  releaseId: z.string(),
  kind: z.enum(["client_bundle", "server_image", "worker_image", "migration_set", "config"]),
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
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  artifacts: z.array(releaseArtifactDtoSchema),
});

export const releasesDtoSchema = z.array(releaseDtoSchema);

export type ReleaseDto = z.infer<typeof releaseDtoSchema>;
export type ReleaseArtifactDto = z.infer<typeof releaseArtifactDtoSchema>;

export const releaseEnvironmentDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  name: z.string(),
  activeReleaseId: z.string().nullable(),
  previousReleaseId: z.string().nullable(),
  updatedBy: z.string(),
  updatedAt: z.string(),
});

export const releaseEnvironmentsDtoSchema = z.array(releaseEnvironmentDtoSchema);

export const releaseChannelDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  channel: z.string(),
  releaseId: z.string(),
  previousReleaseId: z.string().nullable(),
  updatedBy: z.string(),
  updatedAt: z.string(),
});

export const releaseChannelsDtoSchema = z.array(releaseChannelDtoSchema);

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
  });

export type ReleaseGateDecisionDto = z.infer<typeof releaseGateDecisionDtoSchema>;

/** The platform release API, as descriptors. */
export const releaseRouteTable = {
  create: { method: "POST", path: "/api/releases", response: releaseDtoSchema },
  list: { method: "GET", path: "/api/releases", response: releasesDtoSchema },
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
    response: releaseChannelsDtoSchema,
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
    response: releaseEnvironmentsDtoSchema,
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
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;
