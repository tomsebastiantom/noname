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

    const decision = {
      releaseId: "rel-2",
      checksVersion: "c1",
      controlReleaseId: "rel-1",
      dryRun: false,
      decision: "unverified",
      reason: "skipped_gates",
      counts: { verified: 3, unverified: 4, failed: 0, skipped: 4, notRequired: 0 },
      blockedBy: [],
      gates: [
        {
          gateKey: "environment",
          required: true,
          status: "skipped",
          change: "unchanged",
          reason: "unchanged_since_control",
          checks: ["env.readiness"],
          skipKey: `${"a".repeat(64)}@rel-2@c1`,
          basisReleaseId: "rel-1",
          failingCheckIds: [],
        },
      ],
      skips: [
        {
          gateKey: "environment",
          skipKey: `${"a".repeat(64)}@rel-2@c1`,
          reason: "unchanged_since_control",
          basisReleaseId: "rel-1",
        },
      ],
      evidenceId: "ev-1",
    };

    expect(releaseGateDecisionDtoSchema.safeParse(decision).success).toBe(true);
    // A skip without a key is an unattributable claim, so the wire refuses it.
    expect(
      releaseGateChangeDtoSchema.safeParse({ ...decision.gates[0], skipKey: null }).success,
    ).toBe(false);
    expect(
      releaseGateChangeDtoSchema.safeParse({ ...decision.gates[0], status: "probably" }).success,
    ).toBe(false);
    expect(
      releaseGateDecisionDtoSchema.safeParse({ ...decision, decision: "pass", blockedBy: [] })
        .success,
    ).toBe(true);
    expect(releaseGateDecisionDtoSchema.safeParse({ ...decision, decision: "maybe" }).success).toBe(
      false,
    );
    expect(
      releaseGateDecisionDtoSchema.safeParse({
        ...decision,
        counts: { ...decision.counts, skipped: -1 },
      }).success,
    ).toBe(false);
  });
});
