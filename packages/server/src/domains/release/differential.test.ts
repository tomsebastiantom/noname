import { describe, expect, it } from "vitest";
import { ContractError } from "../../kernel/errors/domain-error";
import type { GatePlan, ReleaseGateKey } from "./change-detection";
import {
  countDiffSamples,
  type DifferentialEvidence,
  type DifferentialPlanView,
  type DiffSample,
  type DiffSummary,
  deriveDifferentialOutcomes,
  differentialFailureCheckIds,
  executableGateKeys,
  normalizeDifferentialEvidence,
  parseStoredDifferential,
} from "./differential";

/**
 * The differential protocol's derivation and its storage boundary (RFC-RELEASE-GATE §4/§9/§10).
 *
 * The properties under test are the fail-closed ones: a regression blocks, an unverifiable comparison does not
 * pass, a missing declared check is unverified, and an unknown check may never help while it may always hurt.
 */

const PLAN: DifferentialPlanView = {
  releaseId: "rel-2",
  checksVersion: "c1",
  controlReleaseId: "rel-1",
  gateKeys: [
    "render",
    "differential",
    "catalog",
    "machine",
    "contracts",
    "migration",
    "environment",
  ],
};

function sample(
  classification: DiffSample["classification"],
  overrides: Partial<DiffSample> = {},
): DiffSample {
  return {
    tenantId: "tenant-1",
    route: "/",
    width: 1440,
    classification,
    differences:
      classification === "identical" ? [] : [{ field: "title", control: "Old", candidate: "New" }],
    ...overrides,
  };
}

function diff(samples: DiffSample[], overrides: Partial<DiffSummary> = {}): DiffSummary {
  return {
    controlReleaseId: "rel-1",
    candidateReleaseId: "rel-2",
    checksVersion: "c1",
    allowlistVersion: "allow-2026-12-05",
    samples,
    counts: countDiffSamples(samples),
    ...overrides,
  };
}

function contract(checkId: string, status: "pass" | "fail" | "unverified") {
  return { checkId, status, detail: status === "pass" ? "" : `${checkId} ${status}`, subjects: [] };
}

function dataCheck(checkId: string, status: "pass" | "fail" | "unverified") {
  return {
    checkId,
    status,
    detail: status === "pass" ? "" : `${checkId} ${status}`,
    rowsBefore: 10,
    rowsAfter: 10,
  };
}

function conformance(checkId: string, status: "pass" | "fail" | "unverified") {
  return { checkId, status, detail: status === "pass" ? "" : `${checkId} ${status}` };
}

function outcomeOf(evidence: DifferentialEvidence, gateKey: ReleaseGateKey) {
  return deriveDifferentialOutcomes(PLAN, evidence).find((outcome) => outcome.gateKey === gateKey);
}

describe("diff classification", () => {
  it("passes identical and reviewed-expected samples", () => {
    const evidence: DifferentialEvidence = {
      diff: diff([sample("identical"), sample("expected", { tenantId: "tenant-2" })]),
    };

    expect(outcomeOf(evidence, "differential")).toMatchObject({ status: "pass" });
  });

  it("blocks on a regression", () => {
    const evidence: DifferentialEvidence = {
      diff: diff([sample("regression", { tenantId: "tenant-2" })]),
    };

    expect(outcomeOf(evidence, "differential")).toEqual({
      gateKey: "differential",
      status: "fail",
      failingCheckIds: ["diff.render"],
    });
  });

  it("is unverified when any sample could not be rendered, and never a pass", () => {
    const evidence: DifferentialEvidence = {
      diff: diff([sample("identical"), sample("unverifiable", { tenantId: "tenant-2" })]),
    };

    expect(outcomeOf(evidence, "differential")).toMatchObject({ status: "unverified" });
  });

  it("is unverified when nothing was compared", () => {
    const evidence: DifferentialEvidence = { diff: diff([]) };
    expect(outcomeOf(evidence, "differential")).toMatchObject({ status: "unverified" });
  });

  it("is unverified when the summary is about another release, basis or checks version", () => {
    // The comparison would answer a question about a different release, so it cannot verify this decision.
    expect(
      outcomeOf(
        { diff: diff([sample("identical")], { candidateReleaseId: "rel-9" }) },
        "differential",
      ),
    ).toMatchObject({ status: "unverified" });
    expect(
      outcomeOf(
        { diff: diff([sample("identical")], { controlReleaseId: "rel-9" }) },
        "differential",
      ),
    ).toMatchObject({ status: "unverified" });
    expect(
      outcomeOf({ diff: diff([sample("identical")], { checksVersion: "c9" }) }, "differential"),
    ).toMatchObject({ status: "unverified" });
    expect(
      deriveDifferentialOutcomes(
        { ...PLAN, controlReleaseId: null },
        { diff: diff([sample("identical")]) },
      ).find((outcome) => outcome.gateKey === "differential"),
    ).toMatchObject({ status: "unverified" });
  });
});

describe("contract, data and conformance folds", () => {
  it("passes only when every declared check passed", () => {
    const evidence: DifferentialEvidence = {
      contracts: [
        contract("contract.events", "pass"),
        contract("contract.routes", "pass"),
        contract("R1.resolve", "pass"),
      ],
      data: [dataCheck("migration.rehearsal", "pass"), dataCheck("data.invariants", "pass")],
      environment: [
        conformance("env.readiness", "pass"),
        conformance("env.keys", "pass"),
        conformance("env.migrations", "pass"),
      ],
    };

    expect(outcomeOf(evidence, "contracts")).toMatchObject({ status: "pass" });
    expect(outcomeOf(evidence, "migration")).toMatchObject({ status: "pass" });
    expect(outcomeOf(evidence, "environment")).toMatchObject({ status: "pass" });
  });

  it("is unverified when a declared check is missing - a subset cannot pass a gate", () => {
    const evidence: DifferentialEvidence = {
      contracts: [contract("contract.events", "pass")],
    };

    expect(outcomeOf(evidence, "contracts")).toMatchObject({ status: "unverified" });
  });

  it("is unverified for an unknown check that passed, and blocks for one that failed", () => {
    const passingUnknown: DifferentialEvidence = {
      contracts: [
        contract("contract.events", "pass"),
        contract("contract.routes", "pass"),
        contract("R1.resolve", "pass"),
        contract("contract.unheard-of", "pass"),
      ],
    };
    expect(outcomeOf(passingUnknown, "contracts")).toMatchObject({ status: "unverified" });

    const failingUnknown: DifferentialEvidence = {
      environment: [conformance("env.readiness", "fail"), conformance("env.unheard-of", "fail")],
    };
    expect(outcomeOf(failingUnknown, "environment")).toMatchObject({
      status: "fail",
      failingCheckIds: ["env.readiness", "env.unheard-of"],
    });
  });

  it("folds contradictory reports to the worse status, and refuses to trust a duplicate", () => {
    const contradictory: DifferentialEvidence = {
      data: [
        dataCheck("migration.rehearsal", "pass"),
        dataCheck("migration.rehearsal", "fail"),
        dataCheck("data.invariants", "pass"),
      ],
    };
    expect(outcomeOf(contradictory, "migration")).toMatchObject({ status: "fail" });

    const duplicated: DifferentialEvidence = {
      data: [dataCheck("migration.rehearsal", "pass"), dataCheck("migration.rehearsal", "pass")],
    };
    expect(outcomeOf(duplicated, "migration")).toMatchObject({ status: "unverified" });
  });

  it("does not invent an outcome for a family that was not reported, and ignores one the plan lacks", () => {
    expect(deriveDifferentialOutcomes(PLAN, {})).toEqual([]);

    const noMigrationGate: DifferentialPlanView = { ...PLAN, gateKeys: ["render"] };
    expect(
      deriveDifferentialOutcomes(noMigrationGate, {
        data: [dataCheck("migration.rehearsal", "fail")],
      }),
    ).toEqual([]);
  });

  it("lists every failed check id for a promotion refusal", () => {
    const evidence: DifferentialEvidence = {
      diff: diff([sample("regression", { tenantId: "tenant-2" })]),
      contracts: [contract("contract.events", "fail")],
      environment: [conformance("env.keys", "fail")],
    };

    expect(differentialFailureCheckIds(evidence)).toEqual([
      "contract.events",
      "diff.render",
      "env.keys",
    ]);
  });
});

describe("execution set", () => {
  it("asks the runner for required gates only, and never for a skipped one", () => {
    const gate = (
      gateKey: ReleaseGateKey,
      required: boolean,
      skipKey: string | null,
    ): GatePlan["gates"][number] => ({
      gateKey,
      required,
      status: skipKey ? "unchanged" : "changed",
      reason: skipKey ? "unchanged_since_control" : "input_changed",
      specHash: "a".repeat(64),
      skipKey,
      basisReleaseId: "rel-1",
      checks: [],
      inputs: [],
    });
    const plan: GatePlan = {
      releaseId: "rel-2",
      checksVersion: "c1",
      controlReleaseId: "rel-1",
      gates: [
        gate("render", true, null),
        gate("differential", true, null),
        gate("migration", true, `${"a".repeat(64)}@rel-2@c1`),
        gate("contracts", false, null),
      ],
      skips: [],
    };

    expect(executableGateKeys(plan)).toEqual(["render", "differential"]);
  });
});

describe("stored evidence", () => {
  const evidence: DifferentialEvidence = {
    diff: diff([sample("identical"), sample("expected", { tenantId: "tenant-2" })]),
    contracts: [contract("contract.events", "pass")],
    data: [dataCheck("migration.rehearsal", "pass")],
    environment: [conformance("env.readiness", "pass")],
  };

  it("round-trips normalized evidence", () => {
    expect(parseStoredDifferential(JSON.parse(JSON.stringify(evidence)))).toEqual(evidence);
  });

  it("treats an absent field as no differential, and an empty object as corrupt", () => {
    expect(parseStoredDifferential(undefined)).toBeNull();
    expect(parseStoredDifferential(null)).toBeNull();
    expect(() => parseStoredDifferential({})).toThrow(ContractError);
  });

  it("refuses unknown families and unknown statuses", () => {
    expect(() =>
      parseStoredDifferential({ ...evidence, invented: [contract("x", "pass")] }),
    ).toThrow(ContractError);
    expect(() =>
      parseStoredDifferential({
        contracts: [{ checkId: "contract.events", status: "probably", detail: "x" }],
      }),
    ).toThrow(ContractError);
  });

  it("refuses counts that disagree with the samples", () => {
    const tampered = JSON.parse(JSON.stringify(evidence)) as {
      diff: { counts: { identical: number } };
    };
    tampered.diff.counts.identical = 99;
    expect(() => parseStoredDifferential(tampered)).toThrow(ContractError);
  });

  it("refuses a duplicated sample and a duplicated check", () => {
    expect(() =>
      parseStoredDifferential({
        diff: diff([sample("identical"), sample("identical")]),
      }),
    ).toThrow(ContractError);
    expect(() =>
      parseStoredDifferential({
        contracts: [contract("contract.events", "pass"), contract("contract.events", "pass")],
      }),
    ).toThrow(ContractError);
  });

  it("refuses a non-passing check with no explanation", () => {
    expect(() =>
      parseStoredDifferential({
        contracts: [{ checkId: "contract.events", status: "fail", detail: "" }],
      }),
    ).toThrow(ContractError);
  });

  it("does not let a producer state counts that its samples do not imply", () => {
    // Normalisation is the write-side rule; the read-side rule is that a stored total must agree. Both point at the
    // same invariant: counts are a view of the samples.
    const normalized = normalizeDifferentialEvidence({
      diff: {
        ...diff([sample("identical")]),
        counts: { identical: 5, expected: 0, regression: 0, unverifiable: 0 },
      },
    });
    expect(normalized.diff?.counts.identical).toBe(1);
  });
});
