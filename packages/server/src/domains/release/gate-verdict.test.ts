import { describe, expect, it } from "vitest";
import type { GatePlan } from "./change-detection";
import { changeOutcomes, deriveReleaseDecision, type GateOutcome } from "./gate-verdict";

/**
 * The verdict fold (RFC-RELEASE-GATE §5).
 *
 * Two properties are the reason this lane exists, and both are asserted as properties rather than as one example:
 * a skipped gate can never contribute to `pass`, and a real failure is never downgraded by anything else in the
 * decision.
 */

function outcome(
  gateKey: GateOutcome["gateKey"],
  status: GateOutcome["status"],
  extra: Partial<GateOutcome> = {},
): GateOutcome {
  return { gateKey, status, ...extra };
}

describe("release gate verdict", () => {
  it("passes only when every required gate ran and passed", () => {
    const verdict = deriveReleaseDecision([
      outcome("render", "pass"),
      outcome("migration", "pass"),
    ]);

    expect(verdict.decision).toBe("pass");
    expect(verdict.reason).toBe("verified");
    expect(verdict.counts).toMatchObject({ verified: 2, unverified: 0, failed: 0, skipped: 0 });
  });

  it("never upgrades a skip to a pass", () => {
    const verdict = deriveReleaseDecision([
      outcome("render", "pass"),
      outcome("environment", "skipped", {
        skipKey: "abc@rel-1@c1",
        reason: "unchanged_since_control",
      }),
    ]);

    expect(verdict.decision).toBe("unverified");
    expect(verdict.reason).toBe("skipped_gates");
    expect(verdict.unverifiedBy).toEqual(["environment"]);
    // The counts are side by side, so "one of two gates verified" cannot be mistaken for green.
    expect(verdict.counts).toMatchObject({ verified: 1, unverified: 1, skipped: 1 });
  });

  it("is unverified when every gate was skipped — an unchanged release is not a verified one", () => {
    const verdict = deriveReleaseDecision([
      outcome("render", "skipped", { skipKey: "a@rel-1@c1" }),
      outcome("migration", "skipped", { skipKey: "b@rel-1@c1" }),
    ]);

    expect(verdict.decision).toBe("unverified");
    expect(verdict.counts).toMatchObject({ verified: 0, skipped: 2, unverified: 2 });
  });

  it("never downgrades a real failure, whatever else the decision contains", () => {
    const verdict = deriveReleaseDecision([
      outcome("render", "fail", { failingCheckIds: ["B2.overflow"] }),
      outcome("environment", "skipped", { skipKey: "c@rel-1@c1" }),
      outcome("contracts", "unverified"),
      outcome("migration", "pass"),
    ]);

    expect(verdict.decision).toBe("block");
    expect(verdict.reason).toBe("failing_gates");
    expect(verdict.blockedBy).toEqual(["render"]);
    expect(verdict.counts).toMatchObject({ verified: 1, unverified: 2, failed: 1, skipped: 1 });
  });

  it("blocks on a failure even when every other gate is skipped or not required", () => {
    const verdict = deriveReleaseDecision([
      outcome("machine", "fail"),
      outcome("render", "skipped"),
      outcome("catalog", "not_required"),
    ]);

    expect(verdict.decision).toBe("block");
    expect(verdict.counts).toMatchObject({ notRequired: 1, failed: 1 });
  });

  it("reports unverified for gates that could not run, without calling them skips", () => {
    const verdict = deriveReleaseDecision([
      outcome("render", "pass"),
      outcome("contracts", "unverified"),
    ]);

    expect(verdict.decision).toBe("unverified");
    expect(verdict.reason).toBe("unverified_gates");
    expect(verdict.counts).toMatchObject({ verified: 1, unverified: 1, skipped: 0 });
  });

  it("is unverified, not a vacuous pass, when nothing was required", () => {
    const empty = deriveReleaseDecision([]);
    expect(empty.decision).toBe("unverified");
    expect(empty.reason).toBe("no_required_gates");

    const notRequired = deriveReleaseDecision([outcome("render", "not_required")]);
    expect(notRequired.decision).toBe("unverified");
    expect(notRequired.reason).toBe("no_required_gates");
    expect(notRequired.counts).toMatchObject({ verified: 0, notRequired: 1 });
  });

  it("collapses two outcomes for one gate to the worse one", () => {
    const verdict = deriveReleaseDecision([outcome("render", "pass"), outcome("render", "fail")]);

    expect(verdict.decision).toBe("block");
    expect(verdict.counts.failed).toBe(1);
    expect(verdict.counts.verified).toBe(0);
  });

  it("cannot produce a pass from any mix that contains a skip, an unknown or a failure", () => {
    // The property, not an example: no ordering of non-pass outcomes may reach `pass`.
    const nonPass = ["skipped", "unverified", "fail"] as const;
    for (const status of nonPass) {
      for (const position of [0, 1, 2]) {
        const outcomes: GateOutcome[] = [
          outcome("render", "pass"),
          outcome("differential", "pass"),
          outcome("catalog", "pass"),
        ];
        outcomes.splice(position, 0, outcome("machine", status));
        expect(deriveReleaseDecision(outcomes).decision).not.toBe("pass");
      }
    }
  });
});

describe("change outcomes", () => {
  // The shapes the catalogue can actually produce: `migration` is skippable when its artifact did not move, the
  // always-required `environment` gate never is (it reports its plan reason instead of a skip key), and a gate
  // neither release feeds is `not_required`.
  const skipKey = `${"c".repeat(64)}@rel-2@c1`;
  const plan: GatePlan = {
    releaseId: "rel-2",
    checksVersion: "c1",
    controlReleaseId: "rel-1",
    gates: [
      {
        gateKey: "render",
        required: true,
        status: "changed",
        reason: "input_changed",
        specHash: "a".repeat(64),
        skipKey: null,
        basisReleaseId: "rel-1",
        checks: ["B1.render"],
        inputs: [{ label: "client_bundle", digest: "sha256:b" }],
      },
      {
        gateKey: "migration",
        required: true,
        status: "unchanged",
        reason: "unchanged_since_control",
        specHash: "c".repeat(64),
        skipKey,
        basisReleaseId: "rel-1",
        checks: ["migration.rehearsal"],
        inputs: [{ label: "migration_set", digest: "sha256:d" }],
      },
      {
        gateKey: "environment",
        required: true,
        status: "unchanged",
        reason: "always_required",
        specHash: "e".repeat(64),
        skipKey: null,
        basisReleaseId: "rel-1",
        checks: ["env.readiness"],
        inputs: [{ label: "config", digest: "sha256:f" }],
      },
      {
        gateKey: "contracts",
        required: false,
        status: "unchanged",
        reason: "not_required",
        specHash: null,
        skipKey: null,
        basisReleaseId: "rel-1",
        checks: ["contract.events"],
        inputs: [
          { label: "server_image", digest: null },
          { label: "worker_image", digest: null },
        ],
      },
    ],
    skips: [
      {
        gateKey: "migration",
        skipKey,
        reason: "unchanged_since_control",
        basisReleaseId: "rel-1",
      },
    ],
  };

  it("maps unchanged to skipped (with its key), changed to unverified, and unfed to not_required", () => {
    const outcomes = changeOutcomes(plan);

    expect(outcomes).toMatchObject([
      { gateKey: "render", status: "unverified", reason: "not_run" },
      { gateKey: "migration", status: "skipped", skipKey },
      { gateKey: "environment", status: "unverified", reason: "not_run" },
      { gateKey: "contracts", status: "not_required" },
    ]);
    // The detection-only reading is never a pass: results are missing and one gate was skipped.
    expect(deriveReleaseDecision(outcomes).decision).toBe("unverified");
  });
});
