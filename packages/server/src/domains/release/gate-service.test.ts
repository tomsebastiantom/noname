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
  { gateKey: "machine", status: "pass" },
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

/** A row shaped like the ones `record` writes, for the read-back tests. */
function storedRecord(data: Record<string, unknown>): EvidenceRecord {
  return {
    id: "ev-stored",
    orgId: "platform-org",
    type: "platform.release.gate",
    subjectType: "platform.release",
    subjectId: "rel-2",
    source: "release.gate",
    recordedAt: new Date("2026-11-30T10:05:00.000Z"),
    data,
  } as unknown as EvidenceRecord;
}

function gateRow(
  gateKey: string,
  status: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    gateKey,
    required: true,
    status,
    change: "unchanged",
    reason: status === "skipped" ? "unchanged_since_control" : "ran",
    checks: ["B1.render"],
    skipKey: null,
    basisReleaseId: "rel-1",
    failingCheckIds: [],
    ...extra,
  };
}

describe("release gate service", () => {
  it("cannot skip anything on a first release: no control means unknown, so every gate must run", () => {
    const { service } = fakeEvidence();
    const gate = createReleaseGateService(service);

    const evaluation = gate.preview({ release: release("rel-1"), control: null });

    expect(evaluation.decision).toBe("unverified");
    expect(evaluation.skips).toEqual([]);
    expect(evaluation.gates.every((row) => row.change === "unknown")).toBe(true);
    expect(evaluation.gates.every((row) => row.status === "unverified")).toBe(true);
    // A gate that has not run reports the *plan's* reason, so "no basis to compare" is not lost as "not run yet".
    expect(evaluation.gates.every((row) => row.reason === "no_control_release")).toBe(true);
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
    // differential, catalog and environment are unverified; machine, contracts and migration are skipped.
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

  it("is unverified while a changed gate has not run", () => {
    const gate = createReleaseGateService();

    const evaluation = gate.preview({
      release: release("rel-2", { server_image: "sha256:4444444444444444" }),
      control: release("rel-1"),
    });

    expect(evaluation.decision).toBe("unverified");
    expect(evaluation.gates.find((row) => row.gateKey === "machine")).toMatchObject({
      status: "unverified",
      change: "changed",
      // The row says *why* it is unverified — it has not run because its input changed.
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
    expect(skips.map((skip) => skip.gateKey).sort()).toEqual(["contracts", "machine", "migration"]);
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
    const gate = createReleaseGateService(
      fakeEvidence([storedRecord({ decision: "probably" })]).service,
    );

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("refuses a stored pass that its own gates do not support", async () => {
    // The stored label says pass; the stored gates say one was skipped. Re-derivation wins and the row is rejected,
    // so a written-then-edited row cannot be read back as a pass.
    const data = {
      mode: "gate",
      decision: "pass",
      reason: "verified",
      releaseId: "rel-2",
      checksVersion: "c1",
      controlReleaseId: "rel-1",
      counts: { verified: 1, unverified: 0, failed: 0, skipped: 1, notRequired: 0 },
      blockedBy: [],
      gates: [
        gateRow("render", "pass"),
        gateRow("environment", "skipped", { skipKey: `${"a".repeat(64)}@rel-2@c1` }),
      ],
      skips: [
        {
          gateKey: "environment",
          skipKey: `${"a".repeat(64)}@rel-2@c1`,
          reason: "unchanged_since_control",
          basisReleaseId: "rel-1",
        },
      ],
      actor: "operator-1",
    };
    const gate = createReleaseGateService(fakeEvidence([storedRecord(data)]).service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("rejects a stored row whose counts disagree with its gates", async () => {
    // Decision and gates agree; only the count is wrong. Without this branch a reader would report a total it never
    // computed — and the count is what an operator reads to decide how much was verified.
    const data = {
      mode: "gate",
      decision: "unverified",
      reason: "skipped_gates",
      releaseId: "rel-2",
      checksVersion: "c1",
      controlReleaseId: "rel-1",
      counts: { verified: 2, unverified: 1, failed: 0, skipped: 1, notRequired: 0 },
      blockedBy: [],
      gates: [
        gateRow("render", "pass", { change: "changed" }),
        gateRow("migration", "skipped", {
          skipKey: `${"a".repeat(64)}@rel-2@c1`,
        }),
      ],
      skips: [
        {
          gateKey: "migration",
          skipKey: `${"a".repeat(64)}@rel-2@c1`,
          reason: "unchanged_since_control",
          basisReleaseId: "rel-1",
        },
      ],
      actor: "operator-1",
    };
    const gate = createReleaseGateService(fakeEvidence([storedRecord(data)]).service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("rejects a stored block that does not name its failed gates", async () => {
    const data = {
      mode: "gate",
      decision: "block",
      reason: "failing_gates",
      releaseId: "rel-2",
      checksVersion: "c1",
      controlReleaseId: "rel-1",
      counts: { verified: 0, unverified: 0, failed: 1, skipped: 0, notRequired: 0 },
      blockedBy: [],
      gates: [gateRow("render", "fail", { change: "changed", reason: "ran" })],
      skips: [],
      actor: "operator-1",
    };
    const gate = createReleaseGateService(fakeEvidence([storedRecord(data)]).service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("rejects a stored row that lists one gate twice", async () => {
    // Two rows for one key make counts and the fold ambiguous, so the reader refuses rather than picking one.
    const data = {
      mode: "gate",
      decision: "pass",
      reason: "verified",
      releaseId: "rel-2",
      checksVersion: "c1",
      controlReleaseId: "rel-1",
      counts: { verified: 2, unverified: 0, failed: 0, skipped: 0, notRequired: 0 },
      blockedBy: [],
      gates: [gateRow("render", "pass"), gateRow("render", "pass")],
      skips: [],
      actor: "operator-1",
    };
    const gate = createReleaseGateService(fakeEvidence([storedRecord(data)]).service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("rejects a stored row whose skips list does not match its skipped gates", async () => {
    // A skipped gate with no skip row is the silent skip this lane exists to make unrepresentable.
    const data = {
      mode: "gate",
      decision: "unverified",
      reason: "skipped_gates",
      releaseId: "rel-2",
      checksVersion: "c1",
      controlReleaseId: "rel-1",
      counts: { verified: 0, unverified: 1, failed: 0, skipped: 1, notRequired: 0 },
      blockedBy: [],
      gates: [gateRow("migration", "skipped", { skipKey: `${"a".repeat(64)}@rel-2@c1` })],
      skips: [],
      actor: "operator-1",
    };
    const gate = createReleaseGateService(fakeEvidence([storedRecord(data)]).service);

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

function diffEvidence(samples: ReturnType<typeof diffSample>[] = [diffSample("identical")]) {
  return {
    controlReleaseId: "rel-1",
    candidateReleaseId: "rel-2",
    checksVersion: "c1",
    allowlistVersion: null,
    samples,
    counts: { identical: 1, expected: 0, regression: 0, unverifiable: 0 },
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

    // A client-bundle change makes render/differential/catalog live; environment is always required; machine,
    // contracts and migration proved unchanged and are skipped, so they are not executed.
    expect(seen).toHaveLength(1);
    expect(seen[0]?.gates).toEqual(["render", "differential", "catalog", "environment"]);
    expect([...(seen[0]?.skips ?? [])].sort()).toEqual(["contracts", "machine", "migration"]);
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
    const data = {
      mode: "differential",
      decision: "pass",
      reason: "verified",
      releaseId: "rel-2",
      checksVersion: "c1",
      controlReleaseId: "rel-1",
      differential: {
        diff: {
          controlReleaseId: "rel-1",
          candidateReleaseId: "rel-2",
          checksVersion: "c1",
          allowlistVersion: null,
          samples: [diffSample("regression")],
          counts: { identical: 0, expected: 0, regression: 1, unverifiable: 0 },
        },
      },
      counts: { verified: 1, unverified: 0, failed: 0, skipped: 0, notRequired: 0 },
      blockedBy: [],
      gates: [gateRow("differential", "pass", { change: "changed" })],
      skips: [],
      actor: "operator-1",
    };
    const gate = createReleaseGateService(fakeEvidence([storedRecord(data)]).service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
  });

  it("refuses stored evidence that compares another release", async () => {
    const skipKey = `${"a".repeat(64)}@rel-2@c1`;
    const data = {
      mode: "differential",
      decision: "unverified",
      reason: "skipped_gates",
      releaseId: "rel-2",
      checksVersion: "c1",
      controlReleaseId: "rel-1",
      differential: {
        diff: {
          controlReleaseId: "rel-1",
          candidateReleaseId: "rel-9",
          checksVersion: "c1",
          allowlistVersion: null,
          samples: [diffSample("identical")],
          counts: { identical: 1, expected: 0, regression: 0, unverifiable: 0 },
        },
      },
      counts: { verified: 1, unverified: 1, failed: 0, skipped: 1, notRequired: 0 },
      blockedBy: [],
      gates: [
        gateRow("differential", "pass", { change: "changed" }),
        gateRow("environment", "skipped", { skipKey }),
      ],
      skips: [
        {
          gateKey: "environment",
          skipKey,
          reason: "unchanged_since_control",
          basisReleaseId: "rel-1",
        },
      ],
      actor: "operator-1",
    };
    const gate = createReleaseGateService(fakeEvidence([storedRecord(data)]).service);

    await expect(gate.latest("platform-org", "rel-2")).rejects.toBeInstanceOf(ContractError);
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
      promotionGate({ orgId: "platform-org", releaseId: "rel-2" }),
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
      createPromotionGate(gate)({ orgId: "platform-org", releaseId: "rel-2" }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("allows a release with no decision and a release whose decision is not a block", async () => {
    const evidence = fakeEvidence();
    const gate = createReleaseGateService(evidence.service);
    const promotionGate = createPromotionGate(gate);

    // No decision: E1 routes produce this for tenant-owned releases, and "not run" is not "failed".
    await expect(
      promotionGate({ orgId: "platform-org", releaseId: "rel-9" }),
    ).resolves.toBeUndefined();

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
        diff: diffEvidence(),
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
        { gateKey: "machine", status: "pass" },
      ],
      actor: "operator-1",
    });
    await expect(
      promotionGate({ orgId: "platform-org", releaseId: "rel-2" }),
    ).resolves.toBeUndefined();
  });
});
