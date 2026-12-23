import { describe, expect, it } from "vitest";
import { isLlmError } from "./errors";
import {
  assertLimitAdmission,
  evaluateAlertThresholds,
  evaluateLimitAdmission,
  minLimits,
  monthlyRemaining,
  resolveAlertThresholds,
  resolvePathLimits,
  withLimits,
} from "./limits";

/**
 * Limits truth table (RFC §6.3): every limit is a ceiling; effective values are the field-by-field
 * minimum of the caps in the active path; the aggregate org/user caps are checked against spend
 * across ALL credentials, so a second key cannot bypass the org cap.
 */

describe("minLimits: field-by-field minimum", () => {
  it("takes the minimum over defined layers and ignores undefined/null fields", () => {
    expect(
      minLimits([
        { monthlyTokens: 1000, runTokens: 100, ratePerMinute: 5, concurrency: 1 },
        { monthlyTokens: 2000, runTokens: 50 },
        { monthlyTokens: null, runTokens: null, ratePerMinute: 10 },
        undefined,
        {},
      ]),
    ).toEqual({ monthlyTokens: 1000, runTokens: 50, ratePerMinute: 5, concurrency: 1 });
  });

  it("returns unlimited (null) when no layer defines a dimension", () => {
    expect(minLimits([])).toEqual({
      monthlyTokens: null,
      runTokens: null,
      ratePerMinute: null,
      concurrency: null,
    });
    expect(minLimits([{}, undefined, null])).toEqual({
      monthlyTokens: null,
      runTokens: null,
      ratePerMinute: null,
      concurrency: null,
    });
  });

  it("treats a zero cap as a real ceiling (blocked), not as unset", () => {
    expect(minLimits([{ monthlyTokens: 100 }, { monthlyTokens: 0 }]).monthlyTokens).toBe(0);
  });

  it("withLimits narrows an effective set without mutating the base", () => {
    const base = minLimits([{ monthlyTokens: 1000, runTokens: 100 }]);
    const narrowed = withLimits(base, { monthlyTokens: 300 });
    expect(narrowed).toEqual({
      monthlyTokens: 300,
      runTokens: 100,
      ratePerMinute: null,
      concurrency: null,
    });
    expect(base.monthlyTokens).toBe(1000);
  });
});

describe("resolvePathLimits: org, user and credential scopes", () => {
  const orgLayers = [{ monthlyTokens: 800, runTokens: 80, ratePerMinute: 8, concurrency: 4 }];
  const userLayers = [{ monthlyTokens: 600, runTokens: 60 }];

  it("keeps user layers out of the org scope and credential caps out of both aggregate scopes", () => {
    const limits = resolvePathLimits({
      orgLayers,
      userLayers,
      credentialLimits: { monthlyTokens: 300, runTokens: 30, ratePerMinute: 3, concurrency: 1 },
    });
    expect(limits.org).toEqual({
      monthlyTokens: 800,
      runTokens: 80,
      ratePerMinute: 8,
      concurrency: 4,
    });
    expect(limits.user).toEqual({
      monthlyTokens: 600,
      runTokens: 60,
      ratePerMinute: 8,
      concurrency: 4,
    });
    expect(limits.credential).toEqual({
      monthlyTokens: 300,
      runTokens: 30,
      ratePerMinute: 3,
      concurrency: 1,
    });
  });

  it("without user layers the user scope equals the org scope", () => {
    const limits = resolvePathLimits({ orgLayers });
    expect(limits.user).toEqual(limits.org);
    expect(limits.credential).toEqual(limits.org);
  });
});

describe("evaluateLimitAdmission: aggregate caps cannot be bypassed by a second key", () => {
  const limits = resolvePathLimits({
    orgLayers: [{ monthlyTokens: 1500, runTokens: 500 }],
    credentialLimits: { monthlyTokens: 1000 },
  });

  it("fails the org aggregate cap even when the chosen key has its own remaining budget", () => {
    // Key A spent 800, key B spent 700 → org 1500 of 1500; key B still has 300 of its own cap.
    const result = evaluateLimitAdmission({
      limits,
      usage: { org: 1500, user: null, credential: 700 },
      credentialId: "cred-b",
      upcomingTokens: 1,
    });
    expect(result.ok).toBe(false);
    expect(result.violation).toMatchObject({
      code: "LLM_LIMIT_EXCEEDED",
      scope: "org",
      limit: 1500,
      used: 1500,
      requested: 1,
    });
    expect(result.remaining.orgMonthly).toBe(0);
    expect(result.remaining.credentialMonthly).toBe(300);
  });

  it("checks the per-credential cap against that key's own spend", () => {
    const result = evaluateLimitAdmission({
      limits,
      usage: { org: 900, credential: 900 },
      credentialId: "cred-a",
      upcomingTokens: 200,
    });
    expect(result.ok).toBe(false);
    expect(result.violation).toMatchObject({ scope: "credential", limit: 1000, used: 900 });
  });

  it("checks the user cap against the user's aggregate spend", () => {
    const userLimits = resolvePathLimits({
      orgLayers: [{ monthlyTokens: 1500 }],
      userLayers: [{ monthlyTokens: 500 }],
    });
    const result = evaluateLimitAdmission({
      limits: userLimits,
      usage: { org: 800, user: 500, credential: 100 },
      userId: "user-1",
      credentialId: "cred-a",
      upcomingTokens: 1,
    });
    expect(result.ok).toBe(false);
    expect(result.violation).toMatchObject({ scope: "user", limit: 500, used: 500 });
  });

  it("checks the per-run ceiling against tokens already charged plus the upcoming call", () => {
    const result = evaluateLimitAdmission({
      limits: resolvePathLimits({ orgLayers: [{ runTokens: 500 }] }),
      usage: { org: 0 },
      runTokensUsed: 480,
      upcomingTokens: 30,
    });
    expect(result.ok).toBe(false);
    expect(result.violation).toMatchObject({ scope: "run", limit: 500, used: 480 });
  });

  it("enforces the selected credential's runTokens cap (per-key run cap, min of org/user/key)", () => {
    // org run cap 500, user run cap 400, credential run cap 100 → credential.runTokens = 100.
    const tight = resolvePathLimits({
      orgLayers: [{ runTokens: 500 }],
      userLayers: [{ runTokens: 400 }],
      credentialLimits: { runTokens: 100 },
    });
    expect(tight.credential.runTokens).toBe(100);
    expect(tight.user.runTokens).toBe(400);
    const result = evaluateLimitAdmission({
      limits: tight,
      usage: { org: 50, user: 50, credential: 50 },
      userId: "user-1",
      credentialId: "cred-tight",
      runTokensUsed: 90,
      upcomingTokens: 20,
    });
    // Previously the run check used limits.user.runTokens (400) and missed the key's 100 cap.
    expect(result.ok).toBe(false);
    expect(result.violation).toMatchObject({ scope: "run", limit: 100, used: 90 });
    expect(result.remaining.run).toBe(10);

    // Without a selected credential the user/org run ceiling still applies.
    const noCredential = evaluateLimitAdmission({
      limits: tight,
      usage: { org: 0, user: 0 },
      userId: "user-1",
      runTokensUsed: 410,
      upcomingTokens: 0,
    });
    expect(noCredential.violation).toMatchObject({ scope: "run", limit: 400, used: 410 });
  });

  it("fails closed when a named user/credential scope has no usage counter", () => {
    const limits = resolvePathLimits({
      orgLayers: [{ monthlyTokens: 1000 }],
      userLayers: [{ monthlyTokens: 500 }],
      credentialLimits: { monthlyTokens: 300 },
    });
    for (const input of [
      { limits, usage: { org: 0, credential: 0 }, userId: "user-1" },
      { limits, usage: { org: 0, user: 0 }, credentialId: "cred-a" },
    ]) {
      try {
        evaluateLimitAdmission({ ...input, upcomingTokens: 0 });
        throw new Error("expected evaluateLimitAdmission to throw");
      } catch (cause) {
        expect(isLlmError(cause)).toBe(true);
        if (isLlmError(cause)) expect(cause.code).toBe("LLM_INVALID_SELECTION");
      }
    }
  });

  it("passes when every scope has room and reports the remaining values", () => {
    const result = evaluateLimitAdmission({
      limits,
      usage: { org: 900, user: 400, credential: 300 },
      userId: "user-1",
      credentialId: "cred-a",
      upcomingTokens: 50,
    });
    expect(result).toMatchObject({
      ok: true,
      remaining: { orgMonthly: 600, userMonthly: 1100, credentialMonthly: 700, run: 500 },
    });
  });

  it("throws the typed LLM_LIMIT_EXCEEDED (429) from assertLimitAdmission", () => {
    const failed = evaluateLimitAdmission({
      limits,
      usage: { org: 1500 },
      upcomingTokens: 1,
    });
    try {
      assertLimitAdmission(failed);
      throw new Error("expected assertLimitAdmission to throw");
    } catch (cause) {
      expect(isLlmError(cause)).toBe(true);
      if (isLlmError(cause)) {
        expect(cause.code).toBe("LLM_LIMIT_EXCEEDED");
        expect(cause.httpStatus).toBe(429);
        expect(cause.details).toMatchObject({ scope: "org", limit: 1500, used: 1500 });
      }
    }
    expect(
      assertLimitAdmission({
        ok: true,
        remaining: { orgMonthly: 1, userMonthly: null, credentialMonthly: null, run: null },
      }),
    ).toMatchObject({ ok: true });
  });
});

describe("monthlyRemaining and alert thresholds (notify-only)", () => {
  it("computes remaining monthly tokens", () => {
    expect(monthlyRemaining(1000, 250)).toBe(750);
    expect(monthlyRemaining(1000, 1200)).toBe(0);
    expect(monthlyRemaining(null, 1200)).toBeNull();
  });

  it("notifies at or above the threshold percentage and never enforces", () => {
    const limits = minLimits([{ monthlyTokens: 1000 }]);
    expect(
      evaluateAlertThresholds({
        limits,
        thresholds: { monthlyTokensPercent: 80 },
        monthlyTokensUsed: 799,
      }),
    ).toEqual({ notify: false, percentUsed: 79.9, thresholdPercent: 80 });
    expect(
      evaluateAlertThresholds({
        limits,
        thresholds: { monthlyTokensPercent: 80 },
        monthlyTokensUsed: 800,
      }),
    ).toMatchObject({ notify: true, percentUsed: 80, thresholdPercent: 80 });
    // No threshold or no cap: never notify.
    expect(
      evaluateAlertThresholds({ limits, thresholds: null, monthlyTokensUsed: 1000 }).notify,
    ).toBe(false);
    expect(
      evaluateAlertThresholds({
        limits: minLimits([]),
        thresholds: { monthlyTokensPercent: 80 },
        monthlyTokensUsed: 1000,
      }).notify,
    ).toBe(false);
  });

  it("resolves the first defined threshold in most-specific-first order", () => {
    expect(
      resolveAlertThresholds([null, { monthlyTokensPercent: 80 }, { monthlyTokensPercent: 50 }]),
    ).toEqual({ monthlyTokensPercent: 80 });
    expect(resolveAlertThresholds([null, {}])).toBeNull();
  });
});
