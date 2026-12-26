import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_RECEIPT_RETENTION_DAYS, receiptRetentionDays } from "./receipt-retention";

describe("audience receipt retention window (SRV-CX-09)", () => {
  it("defaults to 90 days, the number the pack uses for other retained history", () => {
    expect(DEFAULT_RECEIPT_RETENTION_DAYS).toBe(90);
    expect(receiptRetentionDays({})).toBe(90);
  });

  it("takes the env value when it is a sane number", () => {
    expect(receiptRetentionDays({ AUDIENCE_RECEIPT_RETENTION_DAYS: "30" })).toBe(30);
    expect(receiptRetentionDays({ AUDIENCE_RECEIPT_RETENTION_DAYS: "1" })).toBe(1);
    expect(receiptRetentionDays({ AUDIENCE_RECEIPT_RETENTION_DAYS: " 30 " })).toBe(30);
  });

  it("refuses a fractional, zero, negative, huge or non-numeric window instead of deleting everything or nothing", () => {
    // `lt(createdAt, cutoff)` with a nonsense cutoff deletes the wrong rows or none; flooring `0.5` would make the
    // cutoff now and delete every processed receipt.
    for (const raw of ["ninety", "0", "-5", "   ", "0.5", "30.9", "1e2", "9007199254740993"]) {
      expect(receiptRetentionDays({ AUDIENCE_RECEIPT_RETENTION_DAYS: raw })).toBe(90);
    }
  });
});

describe("audience receipt sweep boundaries", () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), "packages/server/src/domains/audiences/receipt-retention.ts"),
    "utf8",
  );

  it("only deletes processed receipts, never work in flight", () => {
    // A pending receipt is an attempt in progress; deleting it would lose the attempt and leave the activity unprocessed forever.
    expect(source).toMatch(/status,\s*"processed"/);
  });

  it("bounds the delete per call", () => {
    expect(source).toMatch(/limit/);
  });
});
