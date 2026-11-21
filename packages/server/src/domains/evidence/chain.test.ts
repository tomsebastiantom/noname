import { describe, expect, it } from "vitest";
import {
  type AuditChainEntry,
  type ChainedAuditRow,
  nextAuditLink,
  verifyAuditChain,
} from "./chain";

function entry(overrides: Partial<AuditChainEntry> = {}): AuditChainEntry {
  return {
    orgId: "org-a",
    action: "platform.release.tenant_promoted",
    actorType: "user",
    actorId: "tom",
    subjectType: "tenant.storefront",
    subjectId: "org-a",
    reason: null,
    metadata: { from: null, to: "r_1" },
    occurredAt: new Date("2026-11-20T18:00:00.000Z"),
    correlationId: null,
    idempotencyKey: null,
    ...overrides,
  };
}

/** Builds a chain the way the adapter does: read the head, compute the link, append. */
function buildChain(count: number): ChainedAuditRow[] {
  const rows: ChainedAuditRow[] = [];
  for (let index = 0; index < count; index += 1) {
    const head =
      rows.length > 0
        ? { sequence: rows[rows.length - 1]!.sequence, hash: rows[rows.length - 1]!.hash }
        : null;
    const base = entry({ action: `test.event.${index}` });
    rows.push({ ...base, ...nextAuditLink(head, base) });
  }
  return rows;
}

describe("audit chain — links", () => {
  it("starts at sequence 1 with no predecessor", () => {
    const link = nextAuditLink(null, entry());
    expect(link.sequence).toBe(1);
    expect(link.prevHash).toBeNull();
    expect(link.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("chains to the previous hash", () => {
    const rows = buildChain(3);
    expect(rows[1]!.prevHash).toBe(rows[0]!.hash);
    expect(rows[2]!.prevHash).toBe(rows[1]!.hash);
    expect(rows.map((row) => row.sequence)).toEqual([1, 2, 3]);
  });

  it("is sensitive to every covered field", () => {
    const base = entry();
    const link = nextAuditLink(null, base);
    const tampered = { ...base, metadata: { from: null, to: "r_2" } };

    expect(nextAuditLink(null, tampered).hash).not.toBe(link.hash);
  });

  it("is stable for identical content (no clock, no randomness)", () => {
    expect(nextAuditLink(null, entry()).hash).toBe(nextAuditLink(null, entry()).hash);
  });
});

describe("audit chain — verification", () => {
  it("accepts an intact chain", () => {
    const rows = buildChain(4);
    const result = verifyAuditChain(rows);
    expect(result).toEqual({ ok: true, length: 4, head: rows[3]!.hash });
  });

  it("detects an edited event", () => {
    const rows = buildChain(3);
    const edited = { ...rows[1]!, metadata: { from: null, to: "r_tampered" } };

    const result = verifyAuditChain([rows[0]!, edited, rows[2]!]);
    expect(result).toEqual({ ok: false, brokenAtSequence: 2, reason: "hash_mismatch" });
  });

  it("detects a deleted middle event", () => {
    const rows = buildChain(4);
    const result = verifyAuditChain([rows[0]!, rows[1]!, rows[3]!]);
    expect(result).toEqual({ ok: false, brokenAtSequence: 4, reason: "sequence_gap" });
  });

  it("detects reordering", () => {
    const rows = buildChain(3);
    const result = verifyAuditChain([rows[0]!, rows[2]!, rows[1]!]);
    expect(result.ok).toBe(false);
  });

  it("detects a rewritten predecessor hash", () => {
    const rows = buildChain(3);
    const forged = { ...rows[1]!, prevHash: "f".repeat(64) };
    const result = verifyAuditChain([rows[0]!, forged, rows[2]!]);
    expect(result).toEqual({ ok: false, brokenAtSequence: 2, reason: "previous_hash_mismatch" });
  });

  it("verifies a mid-history slice only with an anchor", () => {
    const rows = buildChain(5);
    const slice = rows.slice(3);

    expect(verifyAuditChain(slice).ok).toBe(false);

    const anchored = verifyAuditChain(slice, {
      sequence: rows[2]!.sequence,
      hash: rows[2]!.hash,
    });
    expect(anchored).toEqual({ ok: true, length: 2, head: rows[4]!.hash });
  });

  it("cannot detect truncation without an anchor — the honest limitation", () => {
    // Dropping the tail leaves a perfectly valid shorter chain. Only an externally held head digest
    // (or a transparency log) makes truncation detectable; the chain does not.
    const rows = buildChain(4);
    expect(verifyAuditChain(rows.slice(0, 2)).ok).toBe(true);
  });
});
