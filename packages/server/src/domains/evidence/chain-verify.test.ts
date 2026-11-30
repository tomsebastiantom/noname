import { describe, expect, it } from "vitest";
import { auditEventHash } from "./chain";
import { verifyAuditChains } from "./chain-verify";
import type { EvidenceAuditEvent } from "./ports";

function entry(sequence: number, prevHash: string | null, action = "tenant.updated") {
  const base = {
    orgId: "org-1",
    action,
    actorType: "user",
    actorId: "u1",
    subjectType: "tenant",
    subjectId: "org-1",
    reason: null,
    metadata: {},
    occurredAt: new Date("2026-11-29T12:00:00Z"),
    correlationId: null,
    idempotencyKey: null,
  };
  const hash = auditEventHash(base, { sequence, prevHash });
  return { ...base, sequence, prevHash, hash };
}

function chain(length: number) {
  const rows: EvidenceAuditEvent[] = [];
  let prevHash: string | null = null;
  for (let sequence = 1; sequence <= length; sequence++) {
    const row = entry(sequence, prevHash);
    rows.push({ ...row, id: `evt-${sequence}`, recordedAt: row.occurredAt } as EvidenceAuditEvent);
    prevHash = row.hash;
  }
  return rows;
}

function deps(rows: EvidenceAuditEvent[], orgIds = ["org-1"]) {
  const mismatches: Array<{ orgId: string; brokenAtSequence: number; reason: string }> = [];
  return {
    mismatches,
    deps: {
      listOrgIds: async () => orgIds,
      listChainPage: async (_orgId: string, afterSequence: number, limit: number) =>
        rows.filter((row) => (row.sequence ?? 0) > afterSequence).slice(0, limit),
      onMismatch: (failure: { orgId: string; brokenAtSequence: number; reason: string }) =>
        mismatches.push(failure),
    },
  };
}

describe("verifyAuditChains", () => {
  it("verifies a clean chain page by page", async () => {
    const { deps: d, mismatches } = deps(chain(5));

    const summary = await verifyAuditChains(d, { pageSize: 2 });

    expect(summary).toEqual({
      orgsChecked: 1,
      eventsChecked: 5,
      failures: 0,
      truncatedOrgs: 0,
    });
    expect(mismatches).toEqual([]);
  });

  it("reports the first break when an event was edited", async () => {
    const rows = chain(4);
    rows[2] = { ...rows[2]!, action: "tenant.deleted" };
    const { deps: d, mismatches } = deps(rows);

    const summary = await verifyAuditChains(d);

    expect(summary.failures).toBe(1);
    expect(mismatches).toEqual([{ orgId: "org-1", brokenAtSequence: 3, reason: "hash_mismatch" }]);
  });

  it("detects a deleted front of the log", async () => {
    // Starting the walk at sequence 1 is what makes this detectable: the surviving row cannot anchor itself.
    const rows = chain(4).slice(1);
    const { deps: d, mismatches } = deps(rows);

    const summary = await verifyAuditChains(d);

    expect(summary.failures).toBe(1);
    expect(mismatches[0]).toMatchObject({ brokenAtSequence: 2, reason: "sequence_gap" });
  });

  it("skips rows written before the chain existed", async () => {
    const legacy = {
      ...entry(1, null),
      id: "evt-1",
      recordedAt: new Date(),
      sequence: null,
      prevHash: null,
      hash: null,
    } as EvidenceAuditEvent;
    const { deps: d, mismatches } = deps([legacy]);

    const summary = await verifyAuditChains(d);

    expect(summary.eventsChecked).toBe(0);
    expect(mismatches).toEqual([]);
  });

  it("stops at the per-run cap and says the org was truncated", async () => {
    const { deps: d } = deps(chain(10));

    const summary = await verifyAuditChains(d, { pageSize: 5, maxEventsPerOrg: 5 });

    expect(summary.truncatedOrgs).toBe(1);
    expect(summary.failures).toBe(0);
  });
});
