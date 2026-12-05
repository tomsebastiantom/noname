import { describe, expect, it } from "vitest";
import type { EvidenceRecord } from "../evidence/ports";
import { createGateVerdictService } from "./verdict";

function record(overrides: {
  decision?: "pass" | "blocked" | "unverified";
  checksVersion?: string;
  unverified?: number;
  skips?: unknown[];
}): EvidenceRecord {
  return {
    id: "ev-1",
    orgId: "org-1",
    type: "platform.eval.run",
    subjectType: "tenant.storefront",
    subjectId: "yogastore",
    correlationId: "run-1",
    recordedAt: new Date("2026-11-12T00:00:00.000Z"),
    data: {
      decision: overrides.decision ?? "pass",
      checksVersion: overrides.checksVersion ?? "v1",
      counts: { pass: 10, fail: 0, skip: 0, unverified: overrides.unverified ?? 0 },
      ...(overrides.skips ? { skips: overrides.skips } : {}),
    },
  } as unknown as EvidenceRecord;
}

function service(rows: EvidenceRecord[]) {
  return createGateVerdictService({
    listRecords: async () => rows,
  } as never);
}

describe("gate verdict", () => {
  it("is missing when no decision exists", async () => {
    await expect(service([]).lookup({ orgId: "org-1" })).resolves.toMatchObject({
      status: "missing",
      reason: "no_decision",
    });
  });

  it("is pass for a clean pass on the same catalogue", async () => {
    await expect(
      service([record({ decision: "pass", checksVersion: "v1" })]).lookup({
        orgId: "org-1",
        checksVersion: "v1",
      }),
    ).resolves.toMatchObject({ status: "pass", runId: "run-1" });
  });

  it("is block when the last decision blocked the tenant", async () => {
    await expect(
      service([record({ decision: "blocked" })]).lookup({ orgId: "org-1", checksVersion: "v1" }),
    ).resolves.toMatchObject({ status: "block", reason: "blocked" });
  });

  it("is unverified when the pass used a different checks catalogue", async () => {
    await expect(
      service([record({ decision: "pass", checksVersion: "v0" })]).lookup({
        orgId: "org-1",
        checksVersion: "v1",
      }),
    ).resolves.toMatchObject({ status: "unverified", reason: "checks_version_mismatch" });
  });

  it("is unverified when required checks were skipped", async () => {
    await expect(
      service([record({ decision: "pass", checksVersion: "v1", unverified: 2 })]).lookup({
        orgId: "org-1",
        checksVersion: "v1",
      }),
    ).resolves.toMatchObject({ status: "unverified", reason: "unverified_checks" });
  });

  it("does not upgrade an unverified decision to a pass", async () => {
    await expect(
      service([record({ decision: "unverified", checksVersion: "v1" })]).lookup({
        orgId: "org-1",
        checksVersion: "v1",
      }),
    ).resolves.toMatchObject({ status: "unverified", reason: "unverified_decision" });
  });

  it("does not upgrade a decision that carries skipped gates to a pass", async () => {
    // The record's own decision says `pass`, but it names gates it did not verify. §3: a skipped check is
    // `unverified`, never `pass` — the label must not be able to overwrite the evidence.
    await expect(
      service([
        record({
          decision: "pass",
          checksVersion: "v1",
          skips: [{ gateKey: "environment", skipKey: "abc@rel-1@v1", reason: "unchanged" }],
        }),
      ]).lookup({ orgId: "org-1", checksVersion: "v1" }),
    ).resolves.toMatchObject({ status: "unverified", reason: "skipped_gates" });
  });

  it("still blocks when the only decision is a skip", async () => {
    await expect(
      service([record({ decision: "blocked", checksVersion: "v1", skips: [] })]).lookup({
        orgId: "org-1",
        checksVersion: "v1",
      }),
    ).resolves.toMatchObject({ status: "block", reason: "blocked" });
  });

  it("is missing when evidence is not wired", async () => {
    await expect(
      createGateVerdictService(undefined).lookup({ orgId: "org-1" }),
    ).resolves.toMatchObject({ status: "missing" });
  });
});
