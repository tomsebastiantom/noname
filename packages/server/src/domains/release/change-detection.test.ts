import { describe, expect, it } from "vitest";
import {
  detectGateChanges,
  type GateChange,
  type GatePlan,
  gateSkipKey,
  gateSpecHash,
  RELEASE_GATES,
  type ReleaseGateKey,
  type ReleaseUnit,
} from "./change-detection";
import type { ReleaseArtifactKind } from "./ports";

/**
 * Change detection over the release unit (RFC-RELEASE-GATE §3, gaps G4/G5).
 *
 * The three statuses the lane must prove are exercised here: `changed` (an input the gate reads moved), `unchanged`
 * (every input matches, so the gate may be skipped by key) and `unknown` (there is no basis for the comparison, or
 * the comparison would be circular — never "unchanged").
 */

const BUNDLE_A = "sha256:1111111111111111";
const BUNDLE_B = "sha256:2222222222222222";
const SERVER_A = "sha256:3333333333333333";
const SERVER_B = "sha256:4444444444444444";
const WORKER_A = "sha256:5555555555555555";
const WORKER_B = "sha256:6666666666666666";
const CONFIG_A = "sha256:7777777777777777";
const CONFIG_B = "sha256:8888888888888888";
const MIGRATION_A = "sha256:9999999999999999";
const MIGRATION_B = "sha256:aaaaaaaabbbbbbbb";

function unit(
  releaseId: string,
  artifacts: Partial<Record<ReleaseArtifactKind, string>>,
  checksVersion = "c1",
): ReleaseUnit {
  return { releaseId, checksVersion, artifacts };
}

function gate(plan: GatePlan, gateKey: ReleaseGateKey): GateChange {
  const found = plan.gates.find((change) => change.gateKey === gateKey);
  if (!found) throw new Error(`gate ${gateKey} missing from the plan`);
  return found;
}

const ALL_KINDS: Partial<Record<ReleaseArtifactKind, string>> = {
  client_bundle: BUNDLE_A,
  server_image: SERVER_A,
  worker_image: WORKER_A,
  migration_set: MIGRATION_A,
  config: CONFIG_A,
};

describe("release gate change detection", () => {
  it("marks the gates the client bundle feeds as changed and leaves the rest alone", () => {
    const plan = detectGateChanges(
      unit("rel-2", { ...ALL_KINDS, client_bundle: BUNDLE_B }),
      unit("rel-1", ALL_KINDS),
    );

    expect(gate(plan, "render")).toMatchObject({ status: "changed", reason: "input_changed" });
    expect(gate(plan, "differential")).toMatchObject({ status: "changed" });
    expect(gate(plan, "catalog")).toMatchObject({ status: "changed" });
    // The migration set did not move, so the gate that reads it may be skipped.
    expect(gate(plan, "migration")).toMatchObject({
      status: "unchanged",
      reason: "unchanged_since_control",
    });
    expect(plan.skips.map((skip) => skip.gateKey)).toContain("migration");
    expect(plan.skips.map((skip) => skip.gateKey)).not.toContain("render");
  });

  it("decides each gate on its own inputs — a changed bundle does not invalidate the migration gate", () => {
    const plan = detectGateChanges(
      unit("rel-2", { ...ALL_KINDS, client_bundle: BUNDLE_B }),
      unit("rel-1", ALL_KINDS),
    );

    expect(gate(plan, "migration")).toMatchObject({ status: "unchanged" });
    expect(gate(plan, "runtime")).toMatchObject({ status: "unchanged" });
    expect(gate(plan, "contracts")).toMatchObject({ status: "unchanged" });
  });

  it("marks a config-only release as a change of the environment gate only", () => {
    const plan = detectGateChanges(
      unit("rel-2", { ...ALL_KINDS, config: CONFIG_B }),
      unit("rel-1", ALL_KINDS),
    );

    expect(gate(plan, "environment")).toMatchObject({ status: "changed", reason: "input_changed" });
    expect(gate(plan, "render")).toMatchObject({ status: "unchanged" });
  });

  it("reads the server image for the aggregate and contract gates, and the worker image for contracts", () => {
    const plan = detectGateChanges(
      unit("rel-2", { ...ALL_KINDS, server_image: SERVER_B }),
      unit("rel-1", ALL_KINDS),
    );
    expect(gate(plan, "runtime")).toMatchObject({ status: "changed" });
    expect(gate(plan, "contracts")).toMatchObject({ status: "changed" });
    expect(gate(plan, "environment")).toMatchObject({ status: "changed" });

    const workerOnly = detectGateChanges(
      unit("rel-2", { ...ALL_KINDS, worker_image: WORKER_B }),
      unit("rel-1", ALL_KINDS),
    );
    expect(gate(workerOnly, "contracts")).toMatchObject({ status: "changed" });
    expect(gate(workerOnly, "runtime")).toMatchObject({ status: "unchanged" });
  });

  it("marks every required gate changed when the checks catalogue changes", () => {
    const plan = detectGateChanges(unit("rel-2", ALL_KINDS, "c2"), unit("rel-1", ALL_KINDS, "c1"));

    expect(
      plan.gates.filter((change) => change.required).every((change) => change.status === "changed"),
    ).toBe(true);
    expect(gate(plan, "render")).toMatchObject({ reason: "checks_version_changed" });
    expect(plan.skips).toEqual([]);
  });

  it("marks a changed migration set as a change of the migration gate only", () => {
    const plan = detectGateChanges(
      unit("rel-2", { ...ALL_KINDS, migration_set: MIGRATION_B }),
      unit("rel-1", ALL_KINDS),
    );

    expect(gate(plan, "migration")).toMatchObject({ status: "changed", reason: "input_changed" });
    expect(gate(plan, "render")).toMatchObject({ status: "unchanged" });
    expect(gate(plan, "environment")).toMatchObject({ status: "unchanged" });
  });

  it("marks every required gate unchanged for an identical release, but never skips the precondition", () => {
    const plan = detectGateChanges(unit("rel-2", ALL_KINDS), unit("rel-1", ALL_KINDS));

    const required = plan.gates.filter((change) => change.required);
    expect(required.length).toBe(RELEASE_GATES.length);
    expect(required.every((change) => change.status === "unchanged")).toBe(true);
    // Every gate but the always-required one can be skipped by key.
    expect(plan.skips).toHaveLength(required.length - 1);
    expect(gate(plan, "environment")).toMatchObject({
      required: true,
      status: "unchanged",
      reason: "always_required",
      skipKey: null,
    });
    expect(plan.skips.map((skip) => skip.gateKey)).not.toContain("environment");
    for (const change of required.filter((row) => row.gateKey !== "environment")) {
      expect(change.skipKey).toBe(`${change.specHash}@rel-2@c1`);
      expect(change.specHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("treats environment conformance as a precondition: always required, never skippable", () => {
    // Neither release ships a config or server artifact, so nothing about them "changed" — and conformance still
    // has to run, because it is a property of the environment, not a consequence of the diff (§6.8, §10).
    const plan = detectGateChanges(
      unit("rel-2", { client_bundle: BUNDLE_B }),
      unit("rel-1", { client_bundle: BUNDLE_A }),
    );

    expect(gate(plan, "environment")).toMatchObject({
      required: true,
      status: "unchanged",
      reason: "always_required",
      specHash: expect.any(String),
      skipKey: null,
    });
    expect(plan.skips).toEqual([]);
  });

  it("keeps the key tied to the release: the same content on a new release gets a new key", () => {
    const first = detectGateChanges(unit("rel-2", ALL_KINDS), unit("rel-1", ALL_KINDS));
    const second = detectGateChanges(unit("rel-3", ALL_KINDS), unit("rel-2", ALL_KINDS));

    const firstSkip = first.skips.find((skip) => skip.gateKey === "render");
    const secondSkip = second.skips.find((skip) => skip.gateKey === "render");
    // Same content, different release: the key differs, so a decision is never inherited across releases.
    expect(firstSkip?.skipKey).not.toBe(secondSkip?.skipKey);
    expect(firstSkip?.skipKey?.endsWith("@rel-2@c1")).toBe(true);
    expect(secondSkip?.skipKey?.endsWith("@rel-3@c1")).toBe(true);
  });

  it("hashes the same inputs to the same spec hash regardless of artifact order or time", () => {
    const render = RELEASE_GATES.find((spec) => spec.key === "render");
    if (!render) throw new Error("render gate missing from the catalogue");

    const forward = gateSpecHash(render, unit("rel-1", ALL_KINDS));
    const reversed = gateSpecHash(
      render,
      unit("rel-1", {
        config: CONFIG_A,
        migration_set: MIGRATION_A,
        worker_image: WORKER_A,
        server_image: SERVER_A,
        client_bundle: BUNDLE_A,
      }),
    );
    expect(reversed).toBe(forward);

    const later = gateSpecHash(render, unit("rel-1", ALL_KINDS, "c9"));
    // `checksVersion` is the key's third part, not part of the content hash.
    expect(later).toBe(forward);
  });

  it("produces a different spec hash for a gate whose own input moved", () => {
    const render = RELEASE_GATES.find((spec) => spec.key === "render");
    const environment = RELEASE_GATES.find((spec) => spec.key === "environment");
    if (!render || !environment) throw new Error("gate catalogue incomplete");

    const before = unit("rel-1", ALL_KINDS);
    const after = unit("rel-2", { ...ALL_KINDS, client_bundle: BUNDLE_B });
    expect(gateSpecHash(render, after)).not.toBe(gateSpecHash(render, before));
    // The environment gate does not read the bundle, so its content hash is untouched.
    expect(gateSpecHash(environment, after)).toBe(gateSpecHash(environment, before));
  });

  it("reports the gate key composition the RFC specifies", () => {
    expect(gateSkipKey({ specHash: "abc", releaseId: "rel-1", checksVersion: "c1" })).toBe(
      "abc@rel-1@c1",
    );
  });

  it("is unknown, never unchanged, when there is no control release", () => {
    const plan = detectGateChanges(unit("rel-1", ALL_KINDS), null);

    expect(gate(plan, "render")).toMatchObject({
      status: "unknown",
      reason: "no_control_release",
      skipKey: null,
    });
    expect(plan.skips).toEqual([]);
    expect(plan.controlReleaseId).toBeNull();
  });

  it("is unknown when the control is the candidate — a release compared with itself proves nothing", () => {
    const same = unit("rel-1", ALL_KINDS);
    const plan = detectGateChanges(same, same);

    expect(gate(plan, "render")).toMatchObject({
      status: "unknown",
      reason: "control_is_candidate",
      skipKey: null,
    });
    expect(plan.skips).toEqual([]);
  });

  it("is not required when neither release feeds the gate, except for the always-required one", () => {
    const plan = detectGateChanges(
      unit("rel-2", { client_bundle: BUNDLE_B }),
      unit("rel-1", { client_bundle: BUNDLE_A }),
    );

    expect(gate(plan, "render")).toMatchObject({ required: true, status: "changed" });
    for (const gateKey of ["runtime", "contracts", "migration"] as const) {
      expect(gate(plan, gateKey)).toMatchObject({
        required: false,
        reason: "not_required",
        skipKey: null,
      });
    }
    expect(gate(plan, "environment")).toMatchObject({ required: true, skipKey: null });
    expect(plan.skips).toEqual([]);
  });

  it("treats a dropped artifact kind as a change, not as 'nothing to compare'", () => {
    const plan = detectGateChanges(
      unit("rel-2", { server_image: SERVER_A }),
      unit("rel-1", ALL_KINDS),
    );

    expect(gate(plan, "render")).toMatchObject({ required: true, status: "changed" });
    expect(gate(plan, "migration")).toMatchObject({ required: true, status: "changed" });
  });

  it("describes every gate with the checks the RFC row requires", () => {
    const plan = detectGateChanges(unit("rel-2", ALL_KINDS), unit("rel-1", ALL_KINDS));

    expect(gate(plan, "render").checks).toEqual(["B1.render", "B2.overflow", "B3.a11y"]);
    expect(gate(plan, "runtime").checks).toContain("M4.runtime");
    expect(gate(plan, "migration").checks).toContain("migration.rehearsal");
    expect(plan.gates.every((change) => change.checks.length > 0)).toBe(true);
  });
});
