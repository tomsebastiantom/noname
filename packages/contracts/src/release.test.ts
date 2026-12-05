import { describe, expect, it } from "vitest";
import {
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
