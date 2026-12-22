import { describe, expect, it } from "vitest";
import {
  ConflictError,
  ContractError,
  ServiceUnavailableError,
} from "../../kernel/errors/domain-error";
import type { EvidenceRecord, EvidenceRecordInput, EvidenceService } from "../evidence/ports";
import type { ReleaseGateKey } from "./change-detection";
import { createPromotionGate, createReleaseGateService } from "./gate-service";
import type { ReleaseArtifactKind, ReleaseDTO } from "./ports";

/**
 * Gate decisions end to end: detect, skip, record, derive (RFC-RELEASE-GATE §3/§5/§8).
 *
 * The two verdict-level properties are asserted here against the *service*, not only the fold: a skipped gate
 * cannot become a pass even when a caller supplies a pass for it, and a real failure stays a block when the rest
 * of the release was skipped.
 */

const DIGESTS: Record<ReleaseArtifactKind, string> = {
  client_bundle: "sha256:1111111111111111",
  server_image: "sha256:3333333333333333",
  worker_image: "sha256:5555555555555555",
  migration_set: "sha256:9999999999999999",
  config: "sha256:7777777777777777",
};

function release(
  id: string,
  overrides: Partial<Record<ReleaseArtifactKind, string>> = {},
  checksVersion = "c1",
): ReleaseDTO {
  const now = new Date("2026-11-30T10:00:00.000Z");
  const artifacts = new Map<ReleaseArtifactKind, string>();
  for (const kind of Object.keys(DIGESTS) as ReleaseArtifactKind[]) {
    artifacts.set(kind, overrides[kind] ?? DIGESTS[kind]);
  }
  return {
    id,
    orgId: "platform-org",
    platformVersion: "1.0.0",
    checksVersion,
    state: "ready",
    contractRelease: false,
    createdBy: "operator-1",
    createdAt: now,
    updatedAt: now,
    artifacts: [...artifacts.entries()].map(([kind, digest], index) => ({
      id: `${id}-${index}`,
      releaseId: id,
      kind,
      ref: `r2://bucket/${kind}`,
      digest,
      createdAt: now,
    })),
  };
}

const ALL_PASS = [
  { gateKey: "render", status: "pass" },
  { gateKey: "differential", status: "pass" },
  { gateKey: "catalog", status: "pass" },
  { gateKey: "runtime", status: "pass" },
  { gateKey: "contracts", status: "pass" },
  { gateKey: "migration", status: "pass" },
  { gateKey: "environment", status: "pass" },
] as const;

function fakeEvidence(seed: EvidenceRecord[] = []) {
  const written: EvidenceRecordInput[] = [];
  const records: EvidenceRecord[] = [...seed];
  const service = {
    async appendRecord(input: EvidenceRecordInput): Promise<EvidenceRecord> {
      written.push(input);
      const record: EvidenceRecord = {
        ...input,
        id: `ev-${records.length + 1}`,
        recordedAt: new Date("2026-11-30T10:05:00.000Z"),
      };
      records.push(record);
      return record;
    },
    async listRecords(query: { type?: string; subjectId?: string; limit?: number }) {
      return records
        .filter((record) => !query.type || record.type === query.type)
        .filter((record) => !query.subjectId || record.subjectId === query.subjectId)
        .slice(-(query.limit ?? records.length))
        .reverse();
    },
  };
  return { written, records, service: service as unknown as EvidenceService };
}

/** Record a real pass row, then let a test corrupt it. Using the writer keeps the fixture's gate set whole. */
async function recordedPassRow(
  mutate?: (data: Record<string, unknown>) => void,
): Promise<ReturnType<typeof fakeEvidence>> {
  const fake = fakeEvidence();
  const gate = createReleaseGateService(fake.service);
  await gate.record({
    release: release("rel-2", {
      client_bundle: "sha256:2222222222222222",
      server_image: "sha256:4444444444444444",
      worker_image: "sha256:6666666666666666",
      migration_set: "sha256:aaaaaaaabbbbbbbb",
      config: "sha256:8888888888888888",
    }),
    control: release("rel-1"),
    outcomes: ALL_PASS.map((result) => ({ ...result })),
    actor: "operator-1",
  });
  const row = fake.records[0];
  if (!row) throw new Error("no evidence row was written");
  mutate?.(row.data as Record<string, unknown>);
  return fake;
}

/** Record a differential pass row (all families pass, 24 identical samples), then let a test corrupt it. */
async function recordedDifferentialPassRow(
  mutate?: (data: Record<string, unknown>) => void,
): Promise<ReturnType<typeof fakeEvidence>> {
  const fake = fakeEvidence();
  const gate = createReleaseGateService(fake.service);
  await gate.record({
    release: release("rel-2", {
      client_bundle: "sha256:2222222222222222",
      server_image: "sha256:4444444444444444",
      worker_image: "sha256:6666666666666666",
      migration_set: "sha256:aaaaaaaabbbbbbbb",
      config: "sha256:8888888888888888",
    }),
    control: release("rel-1"),
    differential: {
      diff: diffEvidence(diffSamples(24)),
      contracts: [
        checks("contract.events", "pass"),
        checks("contract.routes", "pass"),
        checks("R1.resolve", "pass"),
      ],
      data: [dataChecks("migration.rehearsal", "pass"), dataChecks("data.invariants", "pass")],
      environment: [
        conformance("env.readiness", "pass"),
        conformance("env.keys", "pass"),
        conformance("env.migrations", "pass"),
      ],
    },
    outcomes: [
      { gateKey: "render", status: "pass" },
      { gateKey: "catalog", status: "pass" },
      { gateKey: "runtime", status: "pass" },
    ],
    actor: "operator-1",
  });
  const row = fake.records[0];
  if (!row) throw new Error("no evidence row was written");
  mutate?.(row.data as Record<string, unknown>);
  return fake;
}

/** Record a decision with a skipped migration gate (bundle-only change), then let a test corrupt it. */
async function recordedSkippedRow(
  mutate?: (data: Record<string, unknown>) => void,
): Promise<ReturnType<typeof fakeEvidence>> {
  const fake = fakeEvidence();
  const gate = createReleaseGateService(fake.service);
  await gate.record({
    release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
    control: release("rel-1"),
    outcomes: [
      { gateKey: "render", status: "pass" },
      { gateKey: "differential", status: "pass" },
      { gateKey: "catalog", status: "pass" },
    ],
    actor: "operator-1",
  });
  const row = fake.records[0];
  if (!row) throw new Error("no evidence row was written");
  mutate?.(row.data as Record<string, unknown>);
  return fake;
}

describe("release gate service", () => {
  it("blocks a first release whose migration/contract boundaries cannot be verified", () => {
    const { service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    const evaluation = gate.preview({ release: release("rel-1"), control: null });

    // No control means every gate is `unknown`, so every gate must run. The migration and contract boundaries are
    // must-verify (§5 rule 3): "we have nothing to compare against" is a block, not an acknowledgement.
    expect(evaluation.decision).toBe("block");
    expect(evaluation.blockedBy).toEqual(["contracts", "migration"]);
    expect(evaluation.skips).toEqual([]);
    expect(evaluation.gates.every((row) => row.change === "unknown")).toBe(true);
    expect(evaluation.gates.find((row) => row.gateKey === "contracts")).toMatchObject({
      status: "fail",
      reason: "must_verify",
      failingCheckIds: ["contract.events", "contract.routes", "R1.resolve"],
    });
    expect(evaluation.gates.find((row) => row.gateKey === "migration")).toMatchObject({
      status: "fail",
      reason: "must_verify",
      failingCheckIds: ["migration.rehearsal", "data.invariants"],
    });
    // A gate that has not run reports the *plan's* reason, so "no basis to compare" is not lost as "not run yet".
    expect(evaluation.gates.find((row) => row.gateKey === "render")?.reason).toBe(
      "no_control_release",
    );
    expect(evaluation.counts.verified).toBe(0);
  });

  it("skips an unchanged release's gates and reports every one of them", () => {
    const { written, service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    const evaluation = gate.preview({
      release: release("rel-2"),
      control: release("rel-1"),
    });

    expect(evaluation.decision).toBe("unverified");
    expect(evaluation.reason).toBe("skipped_gates");
    // Six of seven gates may be skipped; environment conformance is a precondition and stays unverified.
    expect(evaluation.gates.filter((row) => row.status === "skipped")).toHaveLength(6);
    expect(evaluation.gates.find((row) => row.gateKey === "environment")).toMatchObject({
      status: "unverified",
      change: "unchanged",
      reason: "always_required",
      skipKey: null,
    });
    expect(evaluation.counts).toMatchObject({ verified: 0, skipped: 6, unverified: 7 });
    expect(evaluation.skips.every((skip) => skip.skipKey.endsWith("@rel-2@c1"))).toBe(true);
    // A preview is a plan: nothing is written.
    expect(written).toEqual([]);
  });

  it("does not let a supplied pass turn a skipped gate into a pass", () => {
    const { written, service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    const evaluation = gate.preview({
      release: release("rel-2"),
      control: release("rel-1"),
      // A caller claims every gate ran and passed. Change detection says nothing changed, so there was nothing
      // attributable to run — and §3 says a skipped check is unverified, never pass.
      outcomes: ALL_PASS.map((result) => ({ ...result })),
    });

    expect(evaluation.decision).toBe("unverified");
    // The six skippable gates stay skipped despite the supplied passes; only the always-required gate verifies.
    expect(evaluation.gates.filter((row) => row.status === "skipped")).toHaveLength(6);
    expect(evaluation.counts).toMatchObject({ verified: 1, skipped: 6, unverified: 6 });
    expect(written).toEqual([]);
  });

  it("blocks when one gate is reported both failed and passed", async () => {
    const { service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    // Arrival order must not decide: the fold sees both results and the worst one wins.
    const evaluation = await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      outcomes: [
        { gateKey: "render", status: "fail", failingCheckIds: ["B2.overflow"] },
        { gateKey: "render", status: "pass" },
        { gateKey: "differential", status: "pass" },
        { gateKey: "catalog", status: "pass" },
      ],
      actor: "operator-1",
    });

    expect(evaluation.decision).toBe("block");
    expect(evaluation.blockedBy).toEqual(["render"]);
    expect(evaluation.counts.failed).toBe(1);
    expect(evaluation.gates.find((row) => row.gateKey === "render")).toMatchObject({
      status: "fail",
      failingCheckIds: ["B2.overflow"],
    });
  });

  it("ignores a result that names a gate the catalogue does not have", async () => {
    const { service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    const evaluation = await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      outcomes: [
        { gateKey: "render", status: "pass" },
        { gateKey: "not-a-gate" as ReleaseGateKey, status: "pass" },
        { gateKey: "another" as ReleaseGateKey, status: "unverified" },
      ],
      actor: "operator-1",
    });

    // Nothing to attribute it to, so it can neither verify nor block — and it is never counted.
    expect(evaluation.gates.some((row) => (row.gateKey as string) === "not-a-gate")).toBe(false);
    expect(evaluation.counts.verified).toBe(1);
    // differential, catalog and environment are unverified; aggregate, contracts and migration are skipped.
    expect(evaluation.counts.unverified).toBe(6);
    expect(evaluation.decision).toBe("unverified");
  });

  it("keeps a real failure a block even when everything else was skipped", async () => {
    const { service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    // Only the bundle moved, so only the render/differential/catalog gates are live; one of them fails.
    const evaluation = await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      outcomes: [
        { gateKey: "render", status: "fail", failingCheckIds: ["B2.overflow"] },
        { gateKey: "differential", status: "pass" },
        { gateKey: "catalog", status: "pass" },
      ],
      actor: "operator-1",
    });

    expect(evaluation.decision).toBe("block");
    expect(evaluation.blockedBy).toEqual(["render"]);
    expect(evaluation.counts).toMatchObject({ verified: 2, failed: 1, skipped: 3 });
    expect(evaluation.gates.find((row) => row.gateKey === "environment")).toMatchObject({
      status: "unverified",
      change: "unchanged",
      reason: "always_required",
    });
  });

  it("blocks when a changed must-verify boundary has not run", () => {
    const gate = createReleaseGateService();

    const evaluation = gate.preview({
      release: release("rel-2", { server_image: "sha256:4444444444444444" }),
      control: release("rel-1"),
    });

    // The server image changed, so the aggregate and contracts gates changed too. Contracts crosses a boundary and
    // must be verified: an unrun result is a block, not an acknowledgement.
    expect(evaluation.decision).toBe("block");
    expect(evaluation.blockedBy).toContain("contracts");
    expect(evaluation.gates.find((row) => row.gateKey === "contracts")).toMatchObject({
      status: "fail",
      change: "changed",
      reason: "must_verify",
    });
    expect(evaluation.gates.find((row) => row.gateKey === "runtime")).toMatchObject({
      status: "unverified",
      change: "changed",
      // The row says *why* it is unverified - it has not run because its input changed.
      reason: "input_changed",
    });
    expect(evaluation.gates.find((row) => row.gateKey === "migration")).toMatchObject({
      status: "skipped",
      change: "unchanged",
    });
  });

  it("reaches a pass only when every required gate actually ran and passed", async () => {
    const { service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    const evaluation = await gate.record({
      release: release("rel-2", {
        client_bundle: "sha256:2222222222222222",
        server_image: "sha256:4444444444444444",
        worker_image: "sha256:6666666666666666",
        migration_set: "sha256:aaaaaaaabbbbbbbb",
        config: "sha256:8888888888888888",
      }),
      control: release("rel-1"),
      outcomes: ALL_PASS.map((result) => ({ ...result })),
      actor: "operator-1",
    });

    expect(evaluation.skips).toEqual([]);
    expect(evaluation.decision).toBe("pass");
    expect(evaluation.counts).toMatchObject({ verified: 7, unverified: 0, failed: 0, skipped: 0 });
  });

  it("records one platform.release.gate row carrying every skip with its key and reason", async () => {
    const { written, service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    const evaluation = await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      actor: "operator-1",
    });

    expect(evaluation.evidenceId).toBe("ev-1");
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      type: "platform.release.gate",
      subjectType: "platform.release",
      subjectId: "rel-2",
      source: "release.gate",
      data: {
        mode: "gate",
        decision: "unverified",
        releaseId: "rel-2",
        checksVersion: "c1",
        controlReleaseId: "rel-1",
        actor: "operator-1",
      },
    });
    // RFC §8: the correlation is the decision, not the release. Identity behaviour is asserted in the
    // "identifies identical decisions…" case; here only the shape is pinned.
    const row = written[0];
    if (!row) throw new Error("no evidence was written");
    expect(row.correlationId).toMatch(/^[0-9a-f]{64}$/);
    expect(row.idempotencyKey).toContain(row.correlationId);
    const skips = written[0]?.data.skips as Array<{
      gateKey: string;
      skipKey: string;
      reason: string;
      basisReleaseId: string | null;
    }>;
    expect(skips.map((skip) => skip.gateKey).sort()).toEqual(["contracts", "migration", "runtime"]);
    for (const skip of skips) {
      expect(skip.skipKey).toMatch(/^[0-9a-f]{64}@rel-2@c1$/);
      expect(skip.reason).toBe("unchanged_since_control");
      expect(skip.basisReleaseId).toBe("rel-1");
    }
  });

  it("identifies identical decisions by the same idempotency key, and a new one by a new key", async () => {
    const { written, service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    const candidate = release("rel-2", { client_bundle: "sha256:2222222222222222" });
    await gate.record({ release: candidate, control: release("rel-1"), actor: "operator-1" });
    await gate.record({ release: candidate, control: release("rel-1"), actor: "operator-1" });
    await gate.record({
      release: candidate,
      control: release("rel-1"),
      outcomes: [{ gateKey: "render", status: "pass" }],
      actor: "operator-1",
    });

    expect(written).toHaveLength(3);
    // Behaviour, not the write formula: two different decisions about one release are two identities, and a repeat
    // of the same decision is the same one.
    expect(written[0]?.correlationId).not.toBe(written[2]?.correlationId);
    expect(written[1]?.correlationId).toBe(written[0]?.correlationId);
    expect(written[1]?.idempotencyKey).toBe(written[0]?.idempotencyKey);
    expect(written[2]?.idempotencyKey).not.toBe(written[0]?.idempotencyKey);
  });

  it("blocks when a gate the plan skipped reports a failure, and keeps the failing checks", async () => {
    const { service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    // Nothing changed, so the plan skips six gates and leaves the always-required one unverified. A checker that
    // nonetheless reports a failure for a skipped gate is reporting a real failure, and §5 rule 1 says it blocks.
    const evaluation = await gate.record({
      release: release("rel-2"),
      control: release("rel-1"),
      outcomes: [{ gateKey: "migration", status: "fail", failingCheckIds: ["data.invariants"] }],
      actor: "operator-1",
    });

    expect(evaluation.decision).toBe("block");
    expect(evaluation.blockedBy).toEqual(["migration"]);
    expect(evaluation.counts.failed).toBe(1);
    const migration = evaluation.gates.find((row) => row.gateKey === "migration");
    expect(migration).toMatchObject({
      status: "fail",
      change: "unchanged",
      // The skip is no longer the gate's fate, so it keeps no key and leaves the skip list.
      skipKey: null,
      failingCheckIds: ["data.invariants"],
    });
    expect(evaluation.skips.map((skip) => skip.gateKey)).not.toContain("migration");
    expect(evaluation.skips).toHaveLength(5);
  });

  it("keeps every failing check when two reports fail the same gate", async () => {
    const { service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    const evaluation = await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      outcomes: [
        { gateKey: "render", status: "fail", failingCheckIds: ["B1.render"] },
        { gateKey: "render", status: "fail", failingCheckIds: ["B2.overflow"] },
        { gateKey: "differential", status: "pass" },
        { gateKey: "catalog", status: "pass" },
      ],
      actor: "operator-1",
    });

    expect(evaluation.decision).toBe("block");
    // The row is the worst outcome, but Evidence must still say *what* failed — not just that something did.
    expect(evaluation.gates.find((row) => row.gateKey === "render")).toMatchObject({
      status: "fail",
      failingCheckIds: ["B1.render", "B2.overflow"],
    });
  });

  it("refuses to record without an evidence service rather than skipping silently", async () => {
    const gate = createReleaseGateService();

    await expect(
      gate.record({ release: release("rel-1"), control: null, actor: "operator-1" }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it("reads the recorded decision back, skips included", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);

    const recorded = await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      actor: "operator-1",
    });
    const latest = await gate.latest("platform-org", "rel-2");

    expect(latest).toMatchObject({
      releaseId: "rel-2",
      checksVersion: "c1",
      controlReleaseId: "rel-1",
      decision: recorded.decision,
      reason: recorded.reason,
      evidenceId: recorded.evidenceId,
      dryRun: false,
    });
    expect(latest?.counts).toEqual(recorded.counts);
    expect(latest?.skips).toEqual(recorded.skips);
    expect(latest?.gates).toHaveLength(recorded.gates.length);
  });

  it("is null when the release has no recorded decision", async () => {
    const gate = createReleaseGateService(fakeEvidence().service);
    await expect(gate.latest("platform-org", "rel-9")).resolves.toBeNull();
  });

  it("refuses to read a corrupt decision as 'no decision'", async () => {
    const fake = await recordedPassRow((data) => {
      data.decision = "probably";
    });
    const gate = createReleaseGateService(fake.service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("refuses a stored pass that its own gates do not support", async () => {
    // The stored label says pass; the stored gates say one was skipped. Re-derivation wins and the row is rejected,
    // so a written-then-edited row cannot be read back as a pass.
    const fake = await recordedPassRow((data) => {
      const gates = data.gates as Array<Record<string, unknown>>;
      const render = gates.find((gate) => gate.gateKey === "render");
      if (!render) throw new Error("render gate missing");
      render.status = "skipped";
      render.change = "unchanged";
      render.skipKey = `${"a".repeat(64)}@rel-2@c1`;
    });
    const gate = createReleaseGateService(fake.service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("rejects a stored row whose counts disagree with its gates", async () => {
    // Decision and gates agree; only the count is wrong. Without this branch a reader would report a total it never
    // computed - and the count is what an operator reads to decide how much was verified.
    const fake = await recordedPassRow((data) => {
      (data.counts as Record<string, unknown>).verified = 2;
    });
    const gate = createReleaseGateService(fake.service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("rejects a stored block that does not name its failed gates", async () => {
    const fake = await recordedPassRow((data) => {
      const gates = data.gates as Array<Record<string, unknown>>;
      const render = gates.find((gate) => gate.gateKey === "render");
      if (!render) throw new Error("render gate missing");
      render.status = "fail";
      render.failingCheckIds = ["B2.overflow"];
      data.decision = "block";
      data.reason = "failing_gates";
      data.blockedBy = [];
      (data.counts as Record<string, unknown>).failed = 1;
      (data.counts as Record<string, unknown>).verified = 6;
    });
    const gate = createReleaseGateService(fake.service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("rejects a stored row that lists one gate twice", async () => {
    // Two rows for one key make counts and the fold ambiguous, so the reader refuses rather than picking one.
    const fake = await recordedPassRow((data) => {
      const gates = data.gates as Array<Record<string, unknown>>;
      gates.push({ ...gates[0] });
    });
    const gate = createReleaseGateService(fake.service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("rejects a stored row that drops a gate from the catalogue", async () => {
    // A subset row could omit a must-verify gate and launder its absence.
    const fake = await recordedPassRow((data) => {
      data.gates = (data.gates as Array<Record<string, unknown>>).filter(
        (gate) => gate.gateKey !== "migration",
      );
    });
    const gate = createReleaseGateService(fake.service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("rejects a stored row whose skips list does not match its skipped gates", async () => {
    // A skipped gate with no skip row is the silent skip this lane exists to make unrepresentable.
    const fake = await recordedSkippedRow((data) => {
      data.skips = [];
    });
    const gate = createReleaseGateService(fake.service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("rejects a stored skip key that does not bind to this release and checks version", async () => {
    const fake = await recordedSkippedRow((data) => {
      const gates = data.gates as Array<Record<string, unknown>>;
      const migration = gates.find((gate) => gate.gateKey === "migration");
      if (!migration) throw new Error("migration gate missing");
      migration.skipKey = `${"a".repeat(64)}@rel-9@c1`;
      const skips = data.skips as Array<Record<string, unknown>>;
      const skip = skips.find((entry) => entry.gateKey === "migration");
      if (skip) skip.skipKey = migration.skipKey;
    });
    const gate = createReleaseGateService(fake.service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("rejects a stored mode that disagrees with its evidence", async () => {
    const fake = await recordedPassRow((data) => {
      data.mode = "differential";
    });
    const gate = createReleaseGateService(fake.service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("round-trips a pass", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);

    const recorded = await gate.record({
      release: release("rel-2", {
        client_bundle: "sha256:2222222222222222",
        server_image: "sha256:4444444444444444",
        worker_image: "sha256:6666666666666666",
        migration_set: "sha256:aaaaaaaabbbbbbbb",
        config: "sha256:8888888888888888",
      }),
      control: release("rel-1"),
      outcomes: ALL_PASS.map((result) => ({ ...result })),
      actor: "operator-1",
    });
    const latest = await gate.latest("platform-org", "rel-2");

    expect(recorded.decision).toBe("pass");
    expect(latest).toMatchObject({
      decision: "pass",
      reason: "verified",
      blockedBy: [],
      skips: [],
    });
    expect(latest?.counts).toEqual({
      verified: 7,
      unverified: 0,
      failed: 0,
      skipped: 0,
      notRequired: 0,
    });
  });

  it("round-trips a block produced from contradictory reports", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);

    await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      outcomes: [
        { gateKey: "render", status: "fail", failingCheckIds: ["B2.overflow"] },
        { gateKey: "render", status: "pass" },
        { gateKey: "differential", status: "pass" },
        { gateKey: "catalog", status: "pass" },
      ],
      actor: "operator-1",
    });
    const latest = await gate.latest("platform-org", "rel-2");

    expect(latest).toMatchObject({
      decision: "block",
      reason: "failing_gates",
      blockedBy: ["render"],
    });
    expect(latest?.counts.failed).toBe(1);
    expect(latest?.gates.find((row) => row.gateKey === "render")).toMatchObject({
      status: "fail",
      failingCheckIds: ["B2.overflow"],
    });
  });
});

/**
 * The differential run (E2): detection decides what runs, the fold decides the verdict, and one Evidence row
 * carries the evidence with the decision it produced.
 */
function diffSample(
  classification: "identical" | "expected" | "regression" | "unverifiable",
  tenantId = "tenant-1",
) {
  return {
    tenantId,
    route: "/",
    width: 1440,
    classification,
    differences:
      classification === "identical"
        ? []
        : [{ field: "title" as const, control: "Old", candidate: "New" }],
  };
}

/** `count` unique samples, so a diff can meet the RFC §13 Q1 minimum coverage. */
function diffSamples(count: number, classification: "identical" | "expected" = "identical") {
  return Array.from({ length: count }, (_, index) => ({
    ...diffSample(classification, `tenant-${index + 1}`),
    route: `/route-${index + 1}`,
  }));
}

function diffEvidence(
  samples: ReturnType<typeof diffSample>[] = [diffSample("identical")],
  overrides: Record<string, unknown> = {},
) {
  const counts = { identical: 0, expected: 0, regression: 0, unverifiable: 0 };
  for (const sample of samples) counts[sample.classification] += 1;
  return {
    controlReleaseId: "rel-1",
    candidateReleaseId: "rel-2",
    checksVersion: "c1",
    allowlistVersion: null,
    allowlistExpiresAt: null,
    samples,
    counts,
    ...overrides,
  };
}

function checks(checkId: string, status: "pass" | "fail" | "unverified") {
  return { checkId, status, detail: status === "pass" ? "" : `${checkId} ${status}`, subjects: [] };
}

function dataChecks(checkId: string, status: "pass" | "fail" | "unverified") {
  return {
    checkId,
    status,
    detail: status === "pass" ? "" : `${checkId} ${status}`,
    rowsBefore: null,
    rowsAfter: null,
  };
}

function conformance(checkId: string, status: "pass" | "fail" | "unverified") {
  return { checkId, status, detail: status === "pass" ? "" : `${checkId} ${status}` };
}

describe("release differential run", () => {
  it("executes exactly the gates with no skip key, and never asks the runner for a skipped one", async () => {
    const { service } = fakeEvidence();
    const seen: Array<{ gates: readonly string[]; skips: readonly string[] }> = [];
    const gate = createReleaseGateService(service, async (input) => {
      seen.push({ gates: input.gates, skips: input.skips.map((skip) => skip.gateKey) });
      return {};
    });

    const evaluation = await gate.run({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      actor: "operator-1",
      dryRun: true,
    });

    // A client-bundle change makes render/differential/catalog live; environment is always required; aggregate,
    // contracts and migration proved unchanged and are skipped, so they are not executed.
    expect(seen).toHaveLength(1);
    expect(seen[0]?.gates).toEqual(["render", "differential", "catalog", "environment"]);
    expect([...(seen[0]?.skips ?? [])].sort()).toEqual(["contracts", "migration", "runtime"]);
    expect(evaluation.dryRun).toBe(true);
    expect(evaluation.skips).toHaveLength(3);
  });

  it("does not execute when the caller posts the observations", async () => {
    const { service } = fakeEvidence();
    let called = 0;
    const gate = createReleaseGateService(service, async () => {
      called += 1;
      return {};
    });

    await gate.run({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      differential: { diff: diffEvidence() },
      actor: "operator-1",
      dryRun: true,
    });

    expect(called).toBe(0);
  });

  it("validates a runner's output before folding or storing it", async () => {
    const { written, service } = fakeEvidence();
    const duplicate = diffEvidence([diffSample("identical", "tenant-1")]);
    const first = duplicate.samples[0];
    if (!first) throw new Error("fixture sample missing");
    duplicate.samples = [first, first];
    duplicate.counts = { identical: 2, expected: 0, regression: 0, unverifiable: 0 };
    const gate = createReleaseGateService(service, async () => ({ diff: duplicate }));

    await expect(
      gate.run({
        release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
        control: release("rel-1"),
        actor: "operator-1",
      }),
    ).rejects.toBeInstanceOf(ContractError);
    // Rejected, not stored: a row the reader refuses must never reach the append-only history.
    expect(written).toHaveLength(0);
  });

  it("refuses a direct writer call whose diff names another release, without writing", async () => {
    const { written, service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    await expect(
      gate.record({
        release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
        control: release("rel-1"),
        differential: {
          diff: diffEvidence([diffSample("identical")], { candidateReleaseId: "rel-9" }),
        },
        actor: "operator-1",
      }),
    ).rejects.toBeInstanceOf(ContractError);
    expect(written).toHaveLength(0);
  });

  it("blocks on a diff regression and persists the evidence with the decision", async () => {
    const { written, service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    const evaluation = await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      differential: {
        diff: diffEvidence([diffSample("regression")]),
        contracts: [checks("contract.events", "pass")],
        data: [dataChecks("migration.rehearsal", "pass")],
        environment: [conformance("env.readiness", "pass")],
      },
      actor: "operator-1",
    });

    expect(evaluation.decision).toBe("block");
    expect(evaluation.blockedBy).toEqual(["differential"]);
    expect(evaluation.gates.find((row) => row.gateKey === "differential")).toMatchObject({
      status: "fail",
      failingCheckIds: ["diff.render"],
    });
    expect(evaluation.differential?.diff?.counts.regression).toBe(1);

    expect(written).toHaveLength(1);
    expect(written[0]?.data).toMatchObject({
      mode: "differential",
      decision: "block",
      differential: { diff: { counts: { regression: 1 } } },
    });
    // RFC §8 names `diffSummary` and `sample` explicitly; they are stored beside the decision.
    expect(written[0]?.data.diffSummary).toMatchObject({
      candidateReleaseId: "rel-2",
      counts: { regression: 1 },
    });
    expect(written[0]?.data.sample).toMatchObject({
      controlReleaseId: "rel-1",
      skippedGates: expect.arrayContaining(["migration"]),
    });

    // The read path returns the same evidence, not only the verdict.
    const latest = await gate.latest("platform-org", "rel-2");
    expect(latest).toMatchObject({
      decision: "block",
      blockedBy: ["differential"],
      differential: {
        diff: { counts: { regression: 1 } },
        contracts: [{ checkId: "contract.events" }],
      },
    });
  });

  it("never lets a posted pass upgrade a skipped gate, while a posted failure still blocks", async () => {
    const { service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    // Only the bundle moved: the contracts gate is skipped, so a pass for it is not attributable...
    const upgraded = await gate.preview({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      outcomes: [{ gateKey: "contracts", status: "pass" }],
    });
    expect(upgraded.gates.find((row) => row.gateKey === "contracts")?.status).toBe("skipped");

    // ...but a differential failure reported for it is a real observation and blocks (section 5 rule 1).
    const blocked = await gate.preview({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      differential: { contracts: [checks("contract.events", "fail")] },
    });
    expect(blocked.decision).toBe("block");
    expect(blocked.blockedBy).toEqual(["contracts"]);
    expect(blocked.gates.find((row) => row.gateKey === "contracts")).toMatchObject({
      status: "fail",
      skipKey: null,
      failingCheckIds: ["contract.events"],
    });
  });

  it("is unverified, not a vacuous pass, when a run has no evidence and no runner", async () => {
    const gate = createReleaseGateService(fakeEvidence().service);

    const evaluation = await gate.run({
      release: release("rel-2"),
      control: release("rel-1"),
      actor: "operator-1",
      dryRun: true,
    });

    expect(evaluation.decision).toBe("unverified");
    expect(evaluation.differential).toBeNull();
  });

  it("keeps a required unchanged gate unverified when its evidence is absent", async () => {
    const gate = createReleaseGateService(fakeEvidence().service);

    // Only the bundle moved, so only the differential family is reported. Environment has no skip key and no
    // evidence, so it stays unverified: the release cannot be a pass on an unverified precondition.
    const evaluation = await gate.preview({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      differential: { diff: diffEvidence() },
    });

    expect(evaluation.decision).toBe("unverified");
    expect(evaluation.gates.find((row) => row.gateKey === "environment")).toMatchObject({
      status: "unverified",
      reason: "always_required",
    });
  });

  it("identifies two runs by their evidence, so a different observation is a different decision", async () => {
    const { written, service } = fakeEvidence();
    const gate = createReleaseGateService(service);
    const candidate = release("rel-2", { client_bundle: "sha256:2222222222222222" });

    await gate.record({
      release: candidate,
      control: release("rel-1"),
      differential: { diff: diffEvidence([diffSample("identical")]) },
      actor: "operator-1",
    });
    await gate.record({
      release: candidate,
      control: release("rel-1"),
      differential: { diff: diffEvidence([diffSample("identical", "tenant-2")]) },
      actor: "operator-1",
    });
    await gate.record({
      release: candidate,
      control: release("rel-1"),
      differential: { diff: diffEvidence([diffSample("identical")]) },
      actor: "operator-1",
    });

    expect(written[0]?.correlationId).not.toBe(written[1]?.correlationId);
    expect(written[2]?.correlationId).toBe(written[0]?.correlationId);
  });

  it("refuses a stored pass whose own diff records a regression", async () => {
    const fake = await recordedDifferentialPassRow((data) => {
      const differential = data.differential as {
        diff: { samples: Array<{ classification: string }>; counts: Record<string, number> };
      };
      differential.diff.samples[0] = {
        ...differential.diff.samples[0],
        classification: "regression",
      };
      differential.diff.counts.identical = 23;
      differential.diff.counts.regression = 1;
    });
    const gate = createReleaseGateService(fake.service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("refuses stored evidence that compares another release", async () => {
    const fake = await recordedDifferentialPassRow((data) => {
      const differential = data.differential as { diff: { candidateReleaseId: string } };
      differential.diff.candidateReleaseId = "rel-9";
    });
    const gate = createReleaseGateService(fake.service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("refuses a stored pass row whose evidence for a family is not passing", async () => {
    // Symmetric read-back: the gate row says pass, the evidence says the contract check was unverified.
    const fake = await recordedDifferentialPassRow((data) => {
      const differential = data.differential as {
        contracts: Array<{ status: string; detail: string }>;
      };
      const contract = differential.contracts[0];
      if (!contract) throw new Error("contract fixture missing");
      contract.status = "unverified";
      contract.detail = "could not reach the subscriber";
    });
    const gate = createReleaseGateService(fake.service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("re-derives against the stored gate checks, not the live catalogue", async () => {
    // A stored row whose differential gate declares a different check id, with evidence that fails exactly that
    // id. Read-back must use the stored checks (a live-catalogue re-derivation would name `diff.render` and
    // mismatch the stored failing check, refusing a row this module wrote).
    const fake = await recordedDifferentialPassRow((data) => {
      const differential = data.differential as {
        diff: { samples: Array<{ classification: string }>; counts: Record<string, number> };
      };
      differential.diff.samples[0] = {
        ...differential.diff.samples[0],
        classification: "regression",
      };
      differential.diff.counts.identical = 23;
      differential.diff.counts.regression = 1;

      const gates = data.gates as Array<Record<string, unknown>>;
      const diffGate = gates.find((gate) => gate.gateKey === "differential");
      if (!diffGate) throw new Error("differential gate missing");
      diffGate.status = "fail";
      diffGate.change = "changed";
      diffGate.checks = ["custom.diff"];
      diffGate.failingCheckIds = ["custom.diff"];
      data.decision = "block";
      data.reason = "failing_gates";
      data.blockedBy = ["differential"];
      data.counts = { verified: 6, unverified: 0, failed: 1, skipped: 0, notRequired: 0 };
    });
    const gate = createReleaseGateService(fake.service);

    const latest = await gate.latest("platform-org", "rel-2");
    expect(latest).toMatchObject({ decision: "block", blockedBy: ["differential"] });
    expect(latest?.gates.find((row) => row.gateKey === "differential")).toMatchObject({
      status: "fail",
      checks: ["custom.diff"],
      failingCheckIds: ["custom.diff"],
    });
  });
});

describe("release promotion gate", () => {
  it("refuses a release whose latest decision is a block, naming the differential failures", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);
    await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      differential: { diff: diffEvidence([diffSample("regression")]) },
      actor: "operator-1",
    });
    const promotionGate = createPromotionGate(gate);

    await expect(
      promotionGate({ releaseOrgId: "platform-org", releaseId: "rel-2" }),
    ).rejects.toMatchObject({
      details: {
        releaseId: "rel-2",
        blockedBy: ["differential"],
        failingCheckIds: ["diff.render"],
      },
    });
  });

  it("does not let a later unverified decision clear an earlier differential block", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);
    const candidate = release("rel-2", { client_bundle: "sha256:2222222222222222" });
    const control = release("rel-1");

    await gate.record({
      release: candidate,
      control,
      differential: { diff: diffEvidence([diffSample("regression")]) },
      actor: "operator-1",
    });
    // A newer gate-only run with no evidence is `unverified`, not `pass`. It must not launder the block.
    await gate.record({ release: candidate, control, actor: "operator-1" });

    expect((await gate.latest("platform-org", "rel-2"))?.decision).toBe("unverified");
    await expect(
      createPromotionGate(gate)({ releaseOrgId: "platform-org", releaseId: "rel-2" }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("allows a release with no decision and a release whose decision is not a block", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);
    const promotionGate = createPromotionGate(gate);

    // No decision: E1 routes produce this for tenant-owned releases, and "not run" is not "failed".
    await expect(
      promotionGate({ releaseOrgId: "platform-org", releaseId: "rel-9" }),
    ).resolves.toBeNull();

    // A block first, then a newer pass: the pass is the only decision that supersedes an older block.
    await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      differential: { diff: diffEvidence([diffSample("regression")]) },
      actor: "operator-1",
    });

    // A pass with evidence that supports every gate.
    await gate.record({
      release: release("rel-2", {
        client_bundle: "sha256:2222222222222222",
        server_image: "sha256:4444444444444444",
        worker_image: "sha256:6666666666666666",
        migration_set: "sha256:aaaaaaaabbbbbbbb",
        config: "sha256:8888888888888888",
      }),
      control: release("rel-1"),
      differential: {
        diff: diffEvidence(diffSamples(24)),
        contracts: [
          checks("contract.events", "pass"),
          checks("contract.routes", "pass"),
          checks("R1.resolve", "pass"),
        ],
        data: [dataChecks("migration.rehearsal", "pass"), dataChecks("data.invariants", "pass")],
        environment: [
          conformance("env.readiness", "pass"),
          conformance("env.keys", "pass"),
          conformance("env.migrations", "pass"),
        ],
      },
      outcomes: [
        { gateKey: "render", status: "pass" },
        { gateKey: "catalog", status: "pass" },
        { gateKey: "runtime", status: "pass" },
      ],
      actor: "operator-1",
    });
    await expect(
      promotionGate({ releaseOrgId: "platform-org", releaseId: "rel-2" }),
    ).resolves.toMatchObject({ evidenceId: expect.any(String) });
  });

  it("fails closed when the bounded history is exhausted without a pass", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);
    const candidate = release("rel-2", { client_bundle: "sha256:2222222222222222" });
    const control = release("rel-1");
    for (let index = 1; index <= 6; index += 1) {
      await gate.record({
        release: candidate,
        control,
        differential: { diff: diffEvidence([diffSample("identical", `tenant-${index}`)]) },
        actor: "operator-1",
      });
    }

    const promotionGate = createPromotionGate(gate, { historyLimit: 5 });
    await expect(
      promotionGate({ releaseOrgId: "platform-org", releaseId: "rel-2" }),
    ).rejects.toMatchObject({ details: { reason: "history_exhausted" } });
  });

  it("cannot evict a block out of the window with newer unverified decisions", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);
    const candidate = release("rel-2", { client_bundle: "sha256:2222222222222222" });
    const control = release("rel-1");

    await gate.record({
      release: candidate,
      control,
      differential: { diff: diffEvidence([diffSample("regression")]) },
      actor: "operator-1",
    });
    // Five newer unverified decisions push the block outside a five-decision window.
    for (let index = 1; index <= 5; index += 1) {
      await gate.record({
        release: candidate,
        control,
        differential: { diff: diffEvidence([diffSample("identical", `tenant-${index}`)]) },
        actor: "operator-1",
      });
    }

    // The block is no longer visible, but absence of a pass is not a pass: the promotion fails closed.
    const promotionGate = createPromotionGate(gate, { historyLimit: 5 });
    await expect(
      promotionGate({ releaseOrgId: "platform-org", releaseId: "rel-2" }),
    ).rejects.toMatchObject({ details: { reason: "history_exhausted" } });
  });

  it("refuses a platform release with no decision", async () => {
    const gate = createReleaseGateService(fakeEvidence().service);
    const promotionGate = createPromotionGate(gate, { platformOrgId: "platform-org" });

    await expect(
      promotionGate({ releaseOrgId: "platform-org", releaseId: "rel-9" }),
    ).rejects.toMatchObject({ details: { reason: "no_decision" } });
    // A tenant release is not refused for the same state.
    await expect(
      promotionGate({ releaseOrgId: "tenant-1", releaseId: "rel-9" }),
    ).resolves.toBeNull();
  });

  it("requires a recorded acknowledgement for an unverified decision", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);
    const promotionGate = createPromotionGate(gate, { platformOrgId: "platform-org" });
    await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      actor: "operator-1",
    });
    const decision = await gate.latest("platform-org", "rel-2");
    if (!decision?.evidenceId) throw new Error("no decision");

    await expect(
      promotionGate({ releaseOrgId: "platform-org", releaseId: "rel-2" }),
    ).rejects.toMatchObject({ details: { reason: "unverified_without_acknowledgement" } });

    const acknowledgement = await gate.acknowledge({
      orgId: "platform-org",
      releaseId: "rel-2",
      evidenceId: decision.evidenceId,
      reason: "reviewed the skipped gates",
      actor: "operator-1",
    });
    await expect(
      promotionGate({ releaseOrgId: "platform-org", releaseId: "rel-2" }),
    ).resolves.toEqual({ evidenceId: acknowledgement.evidenceId });
  });

  it("does not let an acknowledgement of an older decision certify a newer unverified one", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);
    const candidate = release("rel-2", { client_bundle: "sha256:2222222222222222" });
    const control = release("rel-1");
    await gate.record({
      release: candidate,
      control,
      differential: { diff: diffEvidence([diffSample("identical", "tenant-1")]) },
      actor: "operator-1",
    });
    const first = await gate.latest("platform-org", "rel-2");
    if (!first?.evidenceId) throw new Error("no first decision");
    await gate.acknowledge({
      orgId: "platform-org",
      releaseId: "rel-2",
      evidenceId: first.evidenceId,
      reason: "first decision",
      actor: "operator-1",
    });
    await gate.record({
      release: candidate,
      control,
      differential: { diff: diffEvidence([diffSample("identical", "tenant-2")]) },
      actor: "operator-1",
    });

    const promotionGate = createPromotionGate(gate, { platformOrgId: "platform-org" });
    await expect(
      promotionGate({ releaseOrgId: "platform-org", releaseId: "rel-2" }),
    ).rejects.toMatchObject({ details: { reason: "unverified_without_acknowledgement" } });
  });

  it("does not let a newer unverified decision ride an older pass", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);
    const promotionGate = createPromotionGate(gate, { platformOrgId: "platform-org" });
    const allChanged = release("rel-2", {
      client_bundle: "sha256:2222222222222222",
      server_image: "sha256:4444444444444444",
      worker_image: "sha256:6666666666666666",
      migration_set: "sha256:aaaaaaaabbbbbbbb",
      config: "sha256:8888888888888888",
    });
    const control = release("rel-1");

    // A clean pass first...
    await gate.record({
      release: allChanged,
      control,
      differential: {
        diff: diffEvidence(diffSamples(24)),
        contracts: [
          checks("contract.events", "pass"),
          checks("contract.routes", "pass"),
          checks("R1.resolve", "pass"),
        ],
        data: [dataChecks("migration.rehearsal", "pass"), dataChecks("data.invariants", "pass")],
        environment: [
          conformance("env.readiness", "pass"),
          conformance("env.keys", "pass"),
          conformance("env.migrations", "pass"),
        ],
      },
      outcomes: [
        { gateKey: "render", status: "pass" },
        { gateKey: "catalog", status: "pass" },
        { gateKey: "runtime", status: "pass" },
      ],
      actor: "operator-1",
    });
    // ...then a newer run with nothing verified. The newest decision governs: the pass cannot certify it.
    await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control,
      actor: "operator-1",
    });
    const newest = await gate.latest("platform-org", "rel-2");
    if (!newest?.evidenceId) throw new Error("no newest decision");
    expect(newest.decision).toBe("unverified");

    await expect(
      promotionGate({ releaseOrgId: "platform-org", releaseId: "rel-2" }),
    ).rejects.toMatchObject({ details: { reason: "unverified_without_acknowledgement" } });

    await gate.acknowledge({
      orgId: "platform-org",
      releaseId: "rel-2",
      evidenceId: newest.evidenceId,
      reason: "accepted the unverified run",
      actor: "operator-1",
    });
    await expect(
      promotionGate({ releaseOrgId: "platform-org", releaseId: "rel-2" }),
    ).resolves.toEqual({ evidenceId: newest.evidenceId });
  });

  it("refuses when the newest decision is a block, and never signs it", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);
    await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      differential: { diff: diffEvidence([diffSample("regression")]) },
      actor: "operator-1",
    });
    const block = await gate.latest("platform-org", "rel-2");
    if (!block?.evidenceId) throw new Error("no block decision");

    await expect(
      createPromotionGate(gate, { platformOrgId: "platform-org" })({
        releaseOrgId: "platform-org",
        releaseId: "rel-2",
      }),
    ).rejects.toMatchObject({
      details: { decision: "block", blockedBy: ["differential"] },
    });
    await expect(
      gate.acknowledge({
        orgId: "platform-org",
        releaseId: "rel-2",
        evidenceId: block.evidenceId,
        reason: "please",
        actor: "operator-1",
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("refuses to acknowledge a block, and refuses a promotion from a missing evidence service", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);
    await gate.record({
      release: release("rel-2", { client_bundle: "sha256:2222222222222222" }),
      control: release("rel-1"),
      differential: { diff: diffEvidence([diffSample("regression")]) },
      actor: "operator-1",
    });
    const block = await gate.latest("platform-org", "rel-2");
    if (!block?.evidenceId) throw new Error("no block decision");
    await expect(
      gate.acknowledge({
        orgId: "platform-org",
        releaseId: "rel-2",
        evidenceId: block.evidenceId,
        reason: "please",
        actor: "operator-1",
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    const noEvidenceGate = createReleaseGateService();
    await expect(
      createPromotionGate(noEvidenceGate)({ releaseOrgId: "platform-org", releaseId: "rel-2" }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it("orders same-instant decisions deterministically by id", async () => {
    const fake = await recordedPassRow();
    const row = fake.records[0];
    if (!row) throw new Error("no evidence row");
    const sameTime = new Date("2026-11-30T10:05:00.000Z");
    const evidence = fakeEvidence([
      { ...row, id: "rec-a", recordedAt: sameTime },
      { ...row, id: "rec-b", recordedAt: sameTime },
    ]);
    const gate = createReleaseGateService(evidence.service);

    const history = await gate.history("platform-org", "rel-2");
    expect(history.map((decision) => decision.evidenceId)).toEqual(["rec-b", "rec-a"]);
  });
});
