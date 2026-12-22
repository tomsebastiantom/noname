import { describe, expect, it } from "vitest";
import {
  differentialEvidenceSchema,
  differentialRunRequestSchema,
  diffSampleSchema,
  diffSummarySchema,
  releaseCreateRequestSchema,
  releaseDeployResultDtoSchema,
  releaseDtoSchema,
  releaseGateChangeDtoSchema,
  releaseGateDecisionDtoSchema,
  releaseRouteTable,
  tenantReleasePointerDtoSchema,
} from "./release";

/**
 * The release wire shapes (CON-01).
 *
 * These are shape pins: the routes parsed already, so the tests fail on the parent only by missing export. The behaviour these
 * shapes guard is exercised by the release route suite; what is pinned here is the wire form — ISO strings where the domain holds
 * `Date`s, the closed state vocabulary, and the deploy summary's counted outcomes.
 */
const RELEASE = {
  id: "rel-1",
  orgId: "platform-org",
  platformVersion: "1.0.0",
  checksVersion: "c1",
  state: "ready",
  contractRelease: false,
  createdBy: "operator-1",
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
  artifacts: [
    {
      id: "art-1",
      releaseId: "rel-1",
      kind: "client_bundle",
      ref: "r2://bucket/app.js",
      digest: "abcdef0123",
      createdAt: "2026-11-30T10:00:00.000Z",
    },
  ],
};

describe("release wire shapes", () => {
  it("describes the routes the router registers", () => {
    // The first version guessed the mount and three methods; these assertions are the router's own paths.
    expect(releaseRouteTable.list.path).toBe("/api/releases");
    expect(releaseRouteTable.deploy).toMatchObject({
      method: "POST",
      path: "/api/releases/:id/rollout",
    });
    expect(releaseRouteTable.pointerClearChannel.method).toBe("DELETE");
  });
  it("accepts a release with its artifacts", () => {
    expect(releaseDtoSchema.safeParse(RELEASE).success).toBe(true);
  });

  it("requires the contractRelease acknowledgement on the release record", () => {
    const withoutFlag = Object.fromEntries(
      Object.entries(RELEASE).filter(([key]) => key !== "contractRelease"),
    );

    expect(releaseDtoSchema.safeParse(withoutFlag).success).toBe(false);
    expect(releaseDtoSchema.safeParse({ ...RELEASE, contractRelease: "false" }).success).toBe(
      false,
    );
  });

  it("defaults create-release contractRelease to false and requires an explicit true for a contract release", () => {
    const body = {
      platformVersion: "1.0.0",
      checksVersion: "c1",
      artifacts: [
        {
          kind: "migration_set",
          ref: "packages/server/drizzle/0021_drop_legacy_agent_approvals.sql",
          digest: "sha256:aaaaaaaa",
        },
      ],
    };

    expect(releaseCreateRequestSchema.parse(body).contractRelease).toBe(false);
    expect(
      releaseCreateRequestSchema.parse({ ...body, contractRelease: true }).contractRelease,
    ).toBe(true);
    expect(releaseCreateRequestSchema.safeParse({ ...body, contractRelease: "true" }).success).toBe(
      false,
    );
    expect(releaseRouteTable.create.request).toBe(releaseCreateRequestSchema);
  });

  it("rejects an unknown state and a non-enum artifact kind", () => {
    expect(releaseDtoSchema.safeParse({ ...RELEASE, state: "deployed" }).success).toBe(false);
    expect(
      releaseDtoSchema.safeParse({
        ...RELEASE,
        artifacts: [{ ...RELEASE.artifacts[0], kind: "tarball" }],
      }).success,
    ).toBe(false);
  });

  it("accepts a null pointer and a pointer with a channel", () => {
    expect(tenantReleasePointerDtoSchema.nullable().safeParse(null).success).toBe(true);
    expect(
      tenantReleasePointerDtoSchema.safeParse({
        orgId: "tenant-1",
        releaseId: "rel-1",
        releaseOrgId: "platform-org",
        previousReleaseId: null,
        previousReleaseOrgId: null,
        channel: "production",
        updatedBy: "operator-1",
        updatedAt: "2026-11-30T10:00:00.000Z",
      }).success,
    ).toBe(true);
  });

  it("accepts the pointer the adapter actually maps", () => {
    // The first version invented an `id` and omitted `updatedAt`, so every real pointer failed to parse.
    const mapped = {
      orgId: "tenant-1",
      releaseId: "rel-1",
      releaseOrgId: "platform-org",
      previousReleaseId: null,
      previousReleaseOrgId: null,
      channel: null,
      updatedBy: "operator-1",
      updatedAt: "2026-11-30T10:00:00.000Z",
    };

    expect(tenantReleasePointerDtoSchema.safeParse(mapped).success).toBe(true);
  });

  it("counts a deploy wave's outcomes and rejects a negative one", () => {
    const result = {
      releaseId: "rel-1",
      dryRun: false,
      summary: { promoted: 1, failed: 0, skipped: 0, eligible: 0 },
      results: [{ orgId: "tenant-1", status: "promoted" }],
    };

    expect(releaseDeployResultDtoSchema.safeParse(result).success).toBe(true);
    expect(
      releaseDeployResultDtoSchema.safeParse({
        ...result,
        summary: { ...result.summary, failed: -1 },
      }).success,
    ).toBe(false);
  });

  it("describes the gate routes and keeps the skip key on the wire", () => {
    expect(releaseRouteTable.releaseGate).toMatchObject({
      method: "POST",
      path: "/api/releases/:id/gate",
    });
    expect(releaseRouteTable.releaseGateDecision).toMatchObject({
      method: "GET",
      path: "/api/releases/:id/gate",
    });

    const skipKey = `${"a".repeat(64)}@rel-2@c1`;
    const decision = {
      releaseId: "rel-2",
      checksVersion: "c1",
      controlReleaseId: "rel-1",
      mode: "gate",
      differential: null,
      dryRun: false,
      decision: "unverified",
      reason: "skipped_gates",
      counts: { verified: 1, unverified: 1, failed: 0, skipped: 1, notRequired: 0 },
      blockedBy: [],
      gates: [
        {
          gateKey: "render",
          required: true,
          status: "pass",
          change: "changed",
          reason: "ran",
          checks: ["B1.render"],
          skipKey: null,
          basisReleaseId: "rel-1",
          failingCheckIds: [],
        },
        {
          gateKey: "environment",
          required: true,
          status: "skipped",
          change: "unchanged",
          reason: "unchanged_since_control",
          checks: ["env.readiness"],
          skipKey,
          basisReleaseId: "rel-1",
          failingCheckIds: [],
        },
      ],
      skips: [
        {
          gateKey: "environment",
          skipKey,
          reason: "unchanged_since_control",
          basisReleaseId: "rel-1",
        },
      ],
      evidenceId: "ev-1",
    };

    expect(releaseGateDecisionDtoSchema.safeParse(decision).success).toBe(true);
    // A skip without a key is an unattributable claim, so the wire refuses it.
    expect(
      releaseGateChangeDtoSchema.safeParse({ ...decision.gates[1], skipKey: null }).success,
    ).toBe(false);
    expect(
      releaseGateChangeDtoSchema.safeParse({ ...decision.gates[1], status: "probably" }).success,
    ).toBe(false);
  });

  it("makes a pass that carries a skip or a failure unrepresentable", () => {
    const skipKey = `${"a".repeat(64)}@rel-2@c1`;
    const passGate = {
      gateKey: "render",
      required: true,
      status: "pass" as const,
      change: "changed" as const,
      reason: "ran",
      checks: ["B1.render"],
      skipKey: null,
      basisReleaseId: "rel-1",
      failingCheckIds: [],
    };
    const skippedGate = {
      ...passGate,
      gateKey: "environment",
      status: "skipped" as const,
      change: "unchanged" as const,
      reason: "unchanged_since_control",
      skipKey,
    };
    const base = {
      releaseId: "rel-2",
      checksVersion: "c1",
      controlReleaseId: "rel-1",
      mode: "gate",
      differential: null,
      dryRun: false,
      blockedBy: [],
      gates: [passGate],
      skips: [],
      evidenceId: "ev-1",
    };

    // The shape the fold can produce: everything required ran and passed.
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "pass",
        reason: "verified",
        counts: { verified: 1, unverified: 0, failed: 0, skipped: 0, notRequired: 0 },
      }).success,
    ).toBe(true);

    // The upgrade the contract exists to forbid: `pass` next to a skipped gate.
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "pass",
        reason: "verified",
        counts: { verified: 1, unverified: 1, failed: 0, skipped: 1, notRequired: 0 },
        gates: [passGate, skippedGate],
        skips: [
          {
            gateKey: "environment",
            skipKey,
            reason: "unchanged_since_control",
            basisReleaseId: "rel-1",
          },
        ],
      }).success,
    ).toBe(false);

    // `pass` beside a failure.
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "pass",
        reason: "verified",
        counts: { verified: 0, unverified: 0, failed: 1, skipped: 0, notRequired: 0 },
        gates: [{ ...passGate, status: "fail" }],
      }).success,
    ).toBe(false);

    // Counts are derived, not assertable: a `pass` with an unverified count is refused.
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "pass",
        reason: "verified",
        counts: { verified: 1, unverified: 1, failed: 0, skipped: 0, notRequired: 0 },
      }).success,
    ).toBe(false);

    // `blockedBy` is the failure list, so it is non-empty exactly when the decision is a block.
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "unverified",
        reason: "skipped_gates",
        counts: { verified: 0, unverified: 0, failed: 1, skipped: 0, notRequired: 0 },
        gates: [{ ...passGate, status: "fail" }],
        blockedBy: ["render"],
      }).success,
    ).toBe(false);
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "block",
        reason: "failing_gates",
        counts: { verified: 0, unverified: 0, failed: 1, skipped: 0, notRequired: 0 },
        gates: [{ ...passGate, status: "fail", failingCheckIds: ["B2.overflow"] }],
        blockedBy: [],
      }).success,
    ).toBe(false);

    // A negative count and an unknown decision vocabulary stay refused.
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "pass",
        reason: "verified",
        counts: { verified: 1, unverified: 0, failed: 0, skipped: -1, notRequired: 0 },
      }).success,
    ).toBe(false);
    expect(releaseGateDecisionDtoSchema.safeParse({ ...base, decision: "maybe" }).success).toBe(
      false,
    );

    // §5 rule 4 / §11 P1: a `pass` that verified nothing is vacuous, not green.
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "pass",
        reason: "verified",
        counts: { verified: 0, unverified: 0, failed: 0, skipped: 0, notRequired: 0 },
        gates: [],
      }).success,
    ).toBe(false);
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "pass",
        reason: "verified",
        counts: { verified: 0, unverified: 0, failed: 0, skipped: 0, notRequired: 1 },
        gates: [{ ...passGate, status: "not_required" }],
      }).success,
    ).toBe(false);

    // One row per gate: a duplicate key makes counts and the fold ambiguous.
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "pass",
        reason: "verified",
        counts: { verified: 2, unverified: 0, failed: 0, skipped: 0, notRequired: 0 },
        gates: [passGate, { ...passGate, gateKey: "render" }],
      }).success,
    ).toBe(false);

    // `reason` is the fold's vocabulary, not free text.
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "pass",
        reason: "looks-fine",
        counts: { verified: 1, unverified: 0, failed: 0, skipped: 0, notRequired: 0 },
      }).success,
    ).toBe(false);

    // `reason` is the fold's answer for the decision, not a free label.
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "unverified",
        reason: "verified",
        counts: { verified: 1, unverified: 0, failed: 0, skipped: 0, notRequired: 0 },
      }).success,
    ).toBe(false);
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "pass",
        reason: "skipped_gates",
        counts: { verified: 1, unverified: 0, failed: 0, skipped: 0, notRequired: 0 },
      }).success,
    ).toBe(false);

    // `blockedBy` is the failed-gate list exactly: a block naming a gate that did not fail is refused.
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...base,
        decision: "block",
        reason: "failing_gates",
        counts: { verified: 0, unverified: 0, failed: 1, skipped: 0, notRequired: 0 },
        gates: [{ ...passGate, status: "fail", failingCheckIds: ["B2.overflow"] }],
        blockedBy: ["render", "migration"],
      }).success,
    ).toBe(false);
  });
});

const DIFF_SAMPLE = {
  tenantId: "tenant-1",
  route: "/",
  width: 1440,
  classification: "identical" as const,
  differences: [],
};

function diffSummary(overrides: Record<string, unknown> = {}) {
  return {
    controlReleaseId: "rel-1",
    candidateReleaseId: "rel-2",
    checksVersion: "c1",
    allowlistVersion: null,
    allowlistExpiresAt: null,
    samples: [DIFF_SAMPLE],
    ...overrides,
  };
}

function differentialGate(status: "pass" | "fail" | "unverified" = "fail") {
  return {
    gateKey: "differential",
    required: true,
    status,
    change: "changed",
    reason: "ran",
    checks: ["diff.render"],
    skipKey: null,
    basisReleaseId: "rel-1",
    failingCheckIds: status === "fail" ? ["diff.render"] : [],
  };
}

function decisionWithDifferential(
  differential: Record<string, unknown> | null,
  overrides: Record<string, unknown> = {},
) {
  return {
    releaseId: "rel-2",
    checksVersion: "c1",
    controlReleaseId: "rel-1",
    mode: differential ? "differential" : "gate",
    differential,
    dryRun: false,
    decision: "block",
    reason: "failing_gates",
    counts: { verified: 0, unverified: 0, failed: 1, skipped: 0, notRequired: 0 },
    blockedBy: ["differential"],
    gates: [differentialGate("fail")],
    skips: [],
    evidenceId: "ev-1",
    ...overrides,
  };
}

describe("release differential wire shapes", () => {
  it("describes the differential run and read routes", () => {
    expect(releaseRouteTable.releaseDifferential).toMatchObject({
      method: "POST",
      path: "/api/releases/:id/differential",
    });
    expect(releaseRouteTable.releaseDifferentialRead).toMatchObject({
      method: "GET",
      path: "/api/releases/:id/differential",
    });
    // The request rides on the descriptor, so the route parses its body from the contract rather than a second copy.
    expect(
      differentialRunRequestSchema.safeParse({ dryRun: true, diff: diffSummary() }).success,
    ).toBe(true);
  });

  it("derives counts from the samples instead of trusting a stated total", () => {
    const regression = {
      ...DIFF_SAMPLE,
      tenantId: "tenant-2",
      classification: "regression" as const,
    };
    const parsed = diffSummarySchema.safeParse(
      diffSummary({
        samples: [
          DIFF_SAMPLE,
          regression,
          { ...DIFF_SAMPLE, tenantId: "tenant-3", classification: "unverifiable" },
        ],
        counts: { identical: 99, expected: 0, regression: 0, unverifiable: 0 },
      }),
    );

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.counts).toEqual({
      identical: 1,
      expected: 0,
      regression: 1,
      unverifiable: 1,
    });
  });

  it("refuses an empty diff, a duplicate sample, an unknown classification and an unknown field", () => {
    expect(diffSummarySchema.safeParse(diffSummary({ samples: [] })).success).toBe(false);
    expect(
      diffSummarySchema.safeParse(diffSummary({ samples: [DIFF_SAMPLE, DIFF_SAMPLE] })).success,
    ).toBe(false);
    expect(
      diffSummarySchema.safeParse(
        diffSummary({ samples: [{ ...DIFF_SAMPLE, classification: "probably" }] }),
      ).success,
    ).toBe(false);
    expect(
      diffSummarySchema.safeParse(
        diffSummary({
          samples: [
            { ...DIFF_SAMPLE, differences: [{ field: "price", control: "1", candidate: "2" }] },
          ],
        }),
      ).success,
    ).toBe(false);
    expect(
      diffSummarySchema.safeParse(diffSummary({ samples: [{ ...DIFF_SAMPLE, width: 0 }] })).success,
    ).toBe(false);
  });

  it("refuses a family that is empty, duplicated or silent about a failure", () => {
    expect(
      differentialEvidenceSchema.safeParse({
        contracts: [{ checkId: "contract.events", status: "fail", detail: "" }],
      }).success,
    ).toBe(false);
    expect(
      differentialEvidenceSchema.safeParse({
        contracts: [
          { checkId: "contract.events", status: "pass", detail: "" },
          { checkId: "contract.events", status: "pass", detail: "" },
        ],
      }).success,
    ).toBe(false);
    expect(differentialEvidenceSchema.safeParse({ contracts: [] }).success).toBe(false);
    expect(differentialEvidenceSchema.safeParse({}).success).toBe(false);
    expect(
      differentialEvidenceSchema.safeParse({
        environment: [{ checkId: "env.readiness", status: "pass", detail: "" }],
      }).success,
    ).toBe(true);
  });

  it("accepts a block whose diff records a regression, and refuses the same claim under a pass", () => {
    const regression = { ...DIFF_SAMPLE, classification: "regression" as const };
    const differential = { diff: diffSummary({ samples: [regression] }) };

    expect(
      releaseGateDecisionDtoSchema.safeParse(decisionWithDifferential(differential)).success,
    ).toBe(true);

    // The upgrade the contract exists to forbid: the evidence fails the gate while the gate still says pass.
    expect(
      releaseGateDecisionDtoSchema.safeParse(
        decisionWithDifferential(differential, {
          decision: "unverified",
          reason: "unverified_gates",
          counts: { verified: 1, unverified: 0, failed: 0, skipped: 0, notRequired: 0 },
          blockedBy: [],
          gates: [differentialGate("pass")],
        }),
      ).success,
    ).toBe(false);

    // A pass can never carry a regression, whatever its gates say.
    expect(
      releaseGateDecisionDtoSchema.safeParse(
        decisionWithDifferential(differential, {
          decision: "pass",
          reason: "verified",
          counts: { verified: 1, unverified: 0, failed: 0, skipped: 0, notRequired: 0 },
          blockedBy: [],
          gates: [differentialGate("pass")],
        }),
      ).success,
    ).toBe(false);
  });

  it("refuses a diff that compares another release, control or checks version", () => {
    const differential = { diff: diffSummary() };
    expect(
      releaseGateDecisionDtoSchema.safeParse(
        decisionWithDifferential({ diff: diffSummary({ candidateReleaseId: "rel-9" }) }),
      ).success,
    ).toBe(false);
    expect(
      releaseGateDecisionDtoSchema.safeParse(
        decisionWithDifferential({ diff: diffSummary({ controlReleaseId: "rel-9" }) }),
      ).success,
    ).toBe(false);
    expect(
      releaseGateDecisionDtoSchema.safeParse(
        decisionWithDifferential({ diff: diffSummary({ checksVersion: "c9" }) }),
      ).success,
    ).toBe(false);
    // The control the decision names is the one the diff must have compared.
    expect(
      releaseGateDecisionDtoSchema.safeParse(
        decisionWithDifferential(differential, { controlReleaseId: null }),
      ).success,
    ).toBe(false);
  });

  it("accepts a decision with no differential, and one whose evidence supports its gates", () => {
    expect(releaseGateDecisionDtoSchema.safeParse(decisionWithDifferential(null)).success).toBe(
      true,
    );

    const pass = decisionWithDifferential(
      { diff: diffSummary() },
      {
        decision: "pass",
        reason: "verified",
        counts: { verified: 1, unverified: 0, failed: 0, skipped: 0, notRequired: 0 },
        blockedBy: [],
        gates: [differentialGate("pass")],
      },
    );
    expect(releaseGateDecisionDtoSchema.safeParse(pass).success).toBe(true);
  });

  it("requires an allowlist, an expiry and a recorded difference for every expected sample", () => {
    const expected = {
      ...DIFF_SAMPLE,
      classification: "expected" as const,
      differences: [{ field: "title", control: "Old", candidate: "New" }],
    };
    const base = { samples: [expected] };
    expect(diffSummarySchema.safeParse(diffSummary(base)).success).toBe(false);
    expect(
      diffSummarySchema.safeParse(
        diffSummary({ ...base, allowlistVersion: "allow-1", allowlistExpiresAt: null }),
      ).success,
    ).toBe(false);
    expect(
      diffSummarySchema.safeParse(
        diffSummary({
          samples: [{ ...expected, differences: [] }],
          allowlistVersion: "allow-1",
          allowlistExpiresAt: "2099-01-01T00:00:00.000Z",
        }),
      ).success,
    ).toBe(false);
    expect(
      diffSummarySchema.safeParse(
        diffSummary({
          ...base,
          allowlistVersion: "allow-1",
          allowlistExpiresAt: "2099-01-01T00:00:00.000Z",
        }),
      ).success,
    ).toBe(true);
  });

  it("refuses a self-comparison and a decision whose mode disagrees with its evidence", () => {
    expect(
      diffSummarySchema.safeParse(
        diffSummary({ candidateReleaseId: "rel-1", controlReleaseId: "rel-1" }),
      ).success,
    ).toBe(false);
    expect(
      releaseGateDecisionDtoSchema.safeParse(
        decisionWithDifferential(null, { mode: "differential" }),
      ).success,
    ).toBe(false);
    expect(
      releaseGateDecisionDtoSchema.safeParse(
        decisionWithDifferential({ diff: diffSummary() }, { mode: "gate" }),
      ).success,
    ).toBe(false);
  });

  it("pins the sample shape itself", () => {
    expect(diffSampleSchema.safeParse(DIFF_SAMPLE).success).toBe(true);
    expect(diffSampleSchema.safeParse({ ...DIFF_SAMPLE, width: -1 }).success).toBe(false);
  });
});
