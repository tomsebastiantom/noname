import type { LlmUsageBucket, LlmUsagePage, LlmUsageRowDto } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { PLATFORM_USAGE_BUCKET_KEY, projectOrgUsagePage } from "./usage-projection";

/**
 * Org-facing usage redaction (RFC §6.4/§10): platform credential ids never leave the platform
 * surface. The route tests prove the end-to-end behaviour; these pin the projection itself.
 */

function row(overrides: Partial<LlmUsageRowDto>): LlmUsageRowDto {
  return {
    id: "usage-1",
    orgId: "org-1",
    userId: "user-1",
    agentType: null,
    runId: null,
    taskId: null,
    credentialId: null,
    providerId: "prov-platform",
    funding: "platform",
    model: "gpt-a",
    tokensIn: 10,
    tokensOut: 5,
    tokensTotal: 15,
    period: "2026-12",
    createdAt: "2026-12-12T00:00:00.000Z",
    ...overrides,
  };
}

function bucket(key: string | null, tokensTotal: number, runs = 1): LlmUsageBucket {
  return { key, tokensIn: tokensTotal, tokensOut: 0, tokensTotal, runs };
}

function page(items: LlmUsageRowDto[], byCredential: LlmUsageBucket[]): LlmUsagePage {
  return {
    items,
    nextCursor: null,
    summary: {
      orgId: "org-1",
      period: "2026-12",
      total: { tokensIn: 0, tokensOut: 0, tokensTotal: 0, runs: 0 },
      byCredential,
      byUser: [bucket("user-1", 100)],
      byModel: [bucket("gpt-a", 100)],
      byFunding: [bucket("platform", 100)],
    },
  };
}

describe("projectOrgUsagePage", () => {
  it("redacts platform-funded credential ids in rows and keeps the org's own BYOK ids", () => {
    const byokIds = new Set(["cred-byok-1", "cred-byok-2"]);
    const projected = projectOrgUsagePage(
      page(
        [
          row({ id: "platform-row", funding: "platform", credentialId: "cred-plat-SECRET" }),
          row({ id: "byok-row", funding: "tenant", credentialId: "cred-byok-1" }),
          row({ id: "null-row", funding: "platform", credentialId: null }),
        ],
        [],
      ),
      byokIds,
    );
    expect(projected.items.map((entry) => [entry.id, entry.credentialId])).toEqual([
      ["platform-row", null],
      ["byok-row", "cred-byok-1"],
      ["null-row", null],
    ]);
    // Rows keep funding/provider/model/tokens — only credential identity is redacted.
    expect(projected.items[0]).toMatchObject({
      id: "platform-row",
      funding: "platform",
      providerId: "prov-platform",
      model: "gpt-a",
      tokensTotal: 15,
    });
    expect(JSON.stringify(projected)).not.toContain("cred-plat-SECRET");
  });

  it("fails closed for a tenant row whose credential is not in the org's BYOK set", () => {
    const projected = projectOrgUsagePage(
      page(
        [row({ id: "foreign", funding: "tenant", credentialId: "cred-other-org" })],
        [bucket("cred-other-org", 15)],
      ),
      new Set(["cred-byok-1"]),
    );
    expect(projected.items[0]?.credentialId).toBeNull();
    expect(projected.summary.byCredential).toEqual([
      expect.objectContaining({ key: PLATFORM_USAGE_BUCKET_KEY, tokensTotal: 15 }),
    ]);
    expect(JSON.stringify(projected)).not.toContain("cred-other-org");
  });

  it("collapses every non-BYOK credential bucket into one opaque platform bucket (summed) and keeps BYOK/null buckets", () => {
    const projected = projectOrgUsagePage(
      page(
        [],
        [
          bucket("cred-plat-SECRET", 150, 1),
          bucket("cred-plat-SECRET-2", 50, 2),
          bucket("cred-byok-1", 300, 1),
          bucket(null, 25, 1),
          bucket("cred-stale", 10, 1),
        ],
      ),
      new Set(["cred-byok-1"]),
    );
    const buckets = Object.fromEntries(
      projected.summary.byCredential.map((entry) => [entry.key ?? "null", entry]),
    );
    expect(buckets[PLATFORM_USAGE_BUCKET_KEY]).toMatchObject({
      tokensTotal: 210,
      runs: 4,
    });
    expect(buckets["cred-byok-1"]).toMatchObject({ tokensTotal: 300, runs: 1 });
    expect(buckets.null).toMatchObject({ tokensTotal: 25, runs: 1 });
    expect(Object.keys(buckets).sort()).toEqual(
      ["cred-byok-1", "null", PLATFORM_USAGE_BUCKET_KEY].sort(),
    );
    // Sorted by tokensTotal desc, with the opaque key present and no real platform ids anywhere.
    expect(projected.summary.byCredential.map((entry) => entry.key)).toEqual([
      "cred-byok-1",
      PLATFORM_USAGE_BUCKET_KEY,
      null,
    ]);
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain("cred-plat-SECRET");
    expect(serialized).not.toContain("cred-plat-SECRET-2");
    expect(serialized).not.toContain("cred-stale");
  });

  it("leaves data it does not own untouched (user/model/funding buckets, cursor, totals)", () => {
    const input = page([], []);
    input.nextCursor = "opaque-cursor";
    input.summary.total = { tokensIn: 1, tokensOut: 2, tokensTotal: 3, runs: 4 };
    const projected = projectOrgUsagePage(input, new Set(["cred-byok-1"]));
    expect(projected.nextCursor).toBe("opaque-cursor");
    expect(projected.summary.total).toEqual({ tokensIn: 1, tokensOut: 2, tokensTotal: 3, runs: 4 });
    expect(projected.summary.byUser).toEqual(input.summary.byUser);
    expect(projected.summary.byModel).toEqual(input.summary.byModel);
    expect(projected.summary.byFunding).toEqual(input.summary.byFunding);
    // The projection is pure: the input page is not mutated.
    expect(input.items).toEqual([]);
    expect(input.summary.byCredential).toEqual([]);
  });
});
