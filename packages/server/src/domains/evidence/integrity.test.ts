import { describe, expect, it } from "vitest";
import { evidenceRecordIntegrityHash, evidenceRecordMatches } from "./integrity";

const base = {
  orgId: "org-1",
  type: "commerce.order",
  subjectType: "order",
  subjectId: "order-1",
  data: { total: 1299, currency: "CAD" },
  source: "checkout",
  occurredAt: new Date("2026-11-29T12:00:00Z"),
};

describe("evidenceRecordIntegrityHash", () => {
  it("is stable regardless of object key order", () => {
    const a = evidenceRecordIntegrityHash({ ...base, data: { total: 1299, currency: "CAD" } });
    const b = evidenceRecordIntegrityHash({ ...base, data: { currency: "CAD", total: 1299 } });

    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when the content changes", () => {
    const original = evidenceRecordIntegrityHash(base);
    const tampered = evidenceRecordIntegrityHash({
      ...base,
      data: { total: 1, currency: "CAD" },
    });

    expect(tampered).not.toBe(original);
  });

  it("changes when the subject changes", () => {
    expect(evidenceRecordIntegrityHash({ ...base, subjectId: "order-2" })).not.toBe(
      evidenceRecordIntegrityHash(base),
    );
  });

  it("verifies a stored digest and rejects a mismatch or a missing digest", () => {
    const stored = evidenceRecordIntegrityHash(base);

    expect(evidenceRecordMatches(base, stored)).toBe(true);
    expect(evidenceRecordMatches({ ...base, source: "admin" }, stored)).toBe(false);
    expect(evidenceRecordMatches(base, null)).toBe(false);
  });
});
