import { describe, expect, it } from "vitest";
import { isLlmError } from "./errors";
import { createMemoryLlmStorage, NOW, usageRow } from "./testing/fixtures";
import {
  listUsage,
  monthlyUsageByScope,
  normalizeUsageRecord,
  recordUsage,
  summarizeUsage,
  tokensFromProviderUsage,
  usagePeriodOf,
} from "./usage";

/**
 * Usage ledger rules (RFC §5.4, §6.3): one row per committed attempt, aggregated monthly by
 * credential → user → org (plus model/funding), filtered by funding path so platform and BYOK spend
 * are accounted separately.
 */

describe("usage period and normalisation", () => {
  it("derives the UTC month key", () => {
    expect(usagePeriodOf(new Date("2026-12-23T23:30:00-05:00"))).toBe("2026-12");
    expect(usagePeriodOf(new Date("2026-01-01T00:00:00Z"))).toBe("2026-01");
    expect(usagePeriodOf(new Date("2025-12-31T23:59:59Z"))).toBe("2025-12");
  });

  it("maps provider TokenUsage counters (null → 0, total defaults to in+out)", () => {
    expect(tokensFromProviderUsage({ input: 10, output: 5, total: 15 })).toEqual({
      tokensIn: 10,
      tokensOut: 5,
      tokensTotal: 15,
    });
    expect(tokensFromProviderUsage({ input: 10, output: 5, total: null })).toEqual({
      tokensIn: 10,
      tokensOut: 5,
      tokensTotal: 15,
    });
    expect(tokensFromProviderUsage({ input: null, output: null, total: null })).toEqual({
      tokensIn: 0,
      tokensOut: 0,
      tokensTotal: 0,
    });
  });

  it("normalises an input record: defaults total/period, trims attribution ids", () => {
    const record = normalizeUsageRecord(
      {
        orgId: " org-1 ",
        userId: " user-1 ",
        agentType: " ",
        runId: "run-1",
        taskId: undefined,
        credentialId: "cred-1",
        providerId: "prov-1",
        funding: "tenant",
        model: "gpt-a",
        tokensIn: 10,
        tokensOut: 4,
      },
      NOW,
    );
    expect(record).toEqual({
      orgId: "org-1",
      userId: "user-1",
      agentType: null,
      runId: "run-1",
      taskId: null,
      credentialId: "cred-1",
      providerId: "prov-1",
      funding: "tenant",
      model: "gpt-a",
      tokensIn: 10,
      tokensOut: 4,
      tokensTotal: 14,
      period: "2026-12",
    });
  });

  it("rejects invalid usage records with a typed error", () => {
    const base = {
      orgId: "org-1",
      funding: "platform" as const,
      model: "m",
      tokensIn: 1,
      tokensOut: 1,
    };
    for (const [patch, field] of [
      [{ orgId: "" }, "orgId"],
      [{ model: "" }, "model"],
      [{ tokensIn: -1 }, "tokensIn"],
      [{ tokensOut: 1.5 }, "tokensOut"],
      [{ period: "2026-13" }, "period"],
      [{ period: "2026-1" }, "period"],
    ] as const) {
      try {
        normalizeUsageRecord({ ...base, ...patch }, NOW);
        throw new Error("expected validation to throw");
      } catch (cause) {
        expect(isLlmError(cause), JSON.stringify(patch)).toBe(true);
        if (isLlmError(cause)) {
          expect(cause.code).toBe("LLM_INVALID_SELECTION");
          expect(cause.details?.field).toBe(field);
        }
      }
    }
  });
});

describe("recordUsage → monthly aggregation", () => {
  function seededStorage() {
    return createMemoryLlmStorage({
      usage: [
        usageRow({
          id: "u1",
          orgId: "org-1",
          userId: "user-1",
          credentialId: "cred-a",
          providerId: "prov-1",
          funding: "platform",
          model: "gpt-a",
          tokensIn: 100,
          tokensOut: 50,
          period: "2026-12",
          createdAt: new Date("2026-12-02T00:00:00Z"),
        }),
        usageRow({
          id: "u2",
          orgId: "org-1",
          userId: "user-1",
          credentialId: "cred-b",
          providerId: "prov-1",
          funding: "platform",
          model: "gpt-b",
          tokensIn: 40,
          tokensOut: 10,
          period: "2026-12",
          createdAt: new Date("2026-12-03T00:00:00Z"),
        }),
        usageRow({
          id: "u3",
          orgId: "org-1",
          userId: "user-2",
          credentialId: "cred-c",
          providerId: "prov-1",
          funding: "tenant",
          model: "gpt-a",
          tokensIn: 500,
          tokensOut: 100,
          period: "2026-12",
          createdAt: new Date("2026-12-04T00:00:00Z"),
        }),
        usageRow({
          id: "u4",
          orgId: "org-1",
          userId: null,
          credentialId: "cred-c",
          providerId: "prov-1",
          funding: "tenant",
          model: "gpt-c",
          tokensIn: 20,
          tokensOut: 5,
          period: "2026-11",
          createdAt: new Date("2026-11-30T00:00:00Z"),
        }),
        usageRow({
          id: "u5",
          orgId: "org-2",
          userId: "user-1",
          credentialId: "cred-x",
          providerId: "prov-2",
          funding: "platform",
          model: "gpt-a",
          tokensIn: 999,
          tokensOut: 1,
          period: "2026-12",
          createdAt: new Date("2026-12-05T00:00:00Z"),
        }),
      ],
    });
  }

  it("records one row with a generated id and the default period", async () => {
    const storage = createMemoryLlmStorage();
    const row = await recordUsage(
      storage,
      {
        orgId: "org-1",
        userId: "user-1",
        runId: "run-1",
        taskId: "task-1",
        credentialId: "cred-a",
        providerId: "prov-1",
        funding: "platform",
        model: "gpt-a",
        tokensIn: 12,
        tokensOut: 3,
      },
      { now: NOW, id: "usage-fixed" },
    );
    expect(row).toMatchObject({
      id: "usage-fixed",
      orgId: "org-1",
      period: "2026-12",
      tokensTotal: 15,
      createdAt: NOW.toISOString(),
    });
    expect(storage.state.usage).toHaveLength(1);
  });

  it("aggregates the current period by credential, user, model and funding for one org only", async () => {
    const summary = await summarizeUsage(seededStorage(), { orgId: "org-1", period: "2026-12" });
    expect(summary.total).toEqual({ tokensIn: 640, tokensOut: 160, tokensTotal: 800, runs: 3 });
    expect(summary.byCredential).toEqual([
      { key: "cred-c", tokensIn: 500, tokensOut: 100, tokensTotal: 600, runs: 1 },
      { key: "cred-a", tokensIn: 100, tokensOut: 50, tokensTotal: 150, runs: 1 },
      { key: "cred-b", tokensIn: 40, tokensOut: 10, tokensTotal: 50, runs: 1 },
    ]);
    expect(summary.byUser).toEqual([
      { key: "user-2", tokensIn: 500, tokensOut: 100, tokensTotal: 600, runs: 1 },
      { key: "user-1", tokensIn: 140, tokensOut: 60, tokensTotal: 200, runs: 2 },
    ]);
    expect(summary.byModel).toEqual([
      { key: "gpt-a", tokensIn: 600, tokensOut: 150, tokensTotal: 750, runs: 2 },
      { key: "gpt-b", tokensIn: 40, tokensOut: 10, tokensTotal: 50, runs: 1 },
    ]);
    expect(summary.byFunding).toEqual([
      { key: "tenant", tokensIn: 500, tokensOut: 100, tokensTotal: 600, runs: 1 },
      { key: "platform", tokensIn: 140, tokensOut: 60, tokensTotal: 200, runs: 2 },
    ]);
  });

  it("filters by funding path so platform and BYOK spend are accounted separately", async () => {
    const storage = seededStorage();
    const byok = await summarizeUsage(storage, {
      orgId: "org-1",
      period: "2026-12",
      funding: "tenant",
    });
    expect(byok.total).toEqual({ tokensIn: 500, tokensOut: 100, tokensTotal: 600, runs: 1 });
    expect(byok.byFunding).toEqual([
      { key: "tenant", tokensIn: 500, tokensOut: 100, tokensTotal: 600, runs: 1 },
    ]);
    const platform = await summarizeUsage(storage, {
      orgId: "org-1",
      period: "2026-12",
      funding: "platform",
    });
    expect(platform.total).toEqual({ tokensIn: 140, tokensOut: 60, tokensTotal: 200, runs: 2 });
  });

  it("filters by user, credential and model", async () => {
    const storage = seededStorage();
    expect(
      (await summarizeUsage(storage, { orgId: "org-1", period: "2026-12", userId: "user-1" })).total
        .tokensTotal,
    ).toBe(200);
    expect(
      (await summarizeUsage(storage, { orgId: "org-1", period: "2026-12", credentialId: "cred-b" }))
        .total.tokensTotal,
    ).toBe(50);
    expect(
      (await summarizeUsage(storage, { orgId: "org-1", period: "2026-12", model: "gpt-a" })).total
        .tokensTotal,
    ).toBe(750);
  });

  it("lists rows newest first with optional limit", async () => {
    const storage = seededStorage();
    const rows = await listUsage(storage, { orgId: "org-1", period: "2026-12" });
    expect(rows.map((entry) => entry.id)).toEqual(["u3", "u2", "u1"]);
    expect(
      (await listUsage(storage, { orgId: "org-1", period: "2026-12", limit: 2 })).map(
        (entry) => entry.id,
      ),
    ).toEqual(["u3", "u2"]);
  });

  it("rejects a malformed summary period", async () => {
    await expect(
      summarizeUsage(createMemoryLlmStorage(), { orgId: "org-1", period: "2026-1" }),
    ).rejects.toMatchObject({ code: "LLM_INVALID_SELECTION" });
  });

  it("treats from/to without a period as a cross-month range (never forces the current month)", async () => {
    const storage = seededStorage();
    // Rows: u1/u2/u3 in 2026-12, u4 in 2026-11 (u5 is org-2 and never appears).
    const nov = await listUsage(storage, {
      orgId: "org-1",
      from: new Date("2026-11-01T00:00:00Z"),
      to: new Date("2026-11-30T23:59:59Z"),
      now: NOW,
    });
    // Before the fix a from/to-only query applied period = current month (2026-12) and dropped u4.
    expect(nov.map((entry) => entry.id)).toEqual(["u4"]);

    const range = await listUsage(storage, {
      orgId: "org-1",
      from: new Date("2026-11-01T00:00:00Z"),
      to: new Date("2026-12-31T23:59:59Z"),
      now: NOW,
    });
    expect(range.map((entry) => entry.id).sort()).toEqual(["u1", "u2", "u3", "u4"]);

    // Summary over a range aggregates across months; the period field is the month of `from`.
    const summary = await summarizeUsage(storage, {
      orgId: "org-1",
      from: new Date("2026-11-01T00:00:00Z"),
      to: new Date("2026-12-31T23:59:59Z"),
      now: NOW,
    });
    expect(summary.period).toBe("2026-11");
    expect(summary.total).toMatchObject({ tokensTotal: 825, runs: 4 });
    expect(summary.byFunding.map((bucket) => bucket.key).sort()).toEqual(["platform", "tenant"]);

    // An explicit period still narrows to that month (from/to then apply inside it).
    const december = await listUsage(storage, { orgId: "org-1", period: "2026-12" });
    expect(december.map((entry) => entry.id)).toEqual(["u3", "u2", "u1"]);
    expect(
      (await summarizeUsage(storage, { orgId: "org-1", period: "2026-12" })).total.tokensTotal,
    ).toBe(800);
  });

  it("computes monthly usage per scope (org, user, credential) inside one funding path", async () => {
    const storage = seededStorage();
    const platform = await monthlyUsageByScope(storage, {
      orgId: "org-1",
      period: "2026-12",
      funding: "platform",
      userId: "user-1",
      credentialId: "cred-a",
    });
    expect(platform).toEqual({ org: 200, user: 200, credential: 150 });
    const tenant = await monthlyUsageByScope(storage, {
      orgId: "org-1",
      period: "2026-12",
      funding: "tenant",
      userId: "user-1",
      credentialId: "cred-c",
    });
    expect(tenant).toEqual({ org: 600, user: 0, credential: 600 });
  });
});
