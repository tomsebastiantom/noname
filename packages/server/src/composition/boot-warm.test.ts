import { describe, expect, it, vi } from "vitest";

/**
 * BUG-ADMIN-1, wiring half: boot warms the caches and a warm that fails is a counted log line, not a boot failure.
 *
 * The fix is only real if `bootstrap.ts` calls it. A ZITADEL outage at boot must leave the API serving — the
 * management token falls back to the lazy exchange — so the failure is swallowed *deliberately*, counted per site,
 * which is what `noteSwallowed` exists for (SRV-C-05).
 */

const warm = vi.hoisted(() => ({
  management: undefined as
    | (() => Promise<
        { ok: true; latencyMs: number } | { ok: false; latencyMs: number; error: unknown }
      >)
    | undefined,
  managementCalls: 0,
  edgeCalls: 0,
  edgeResult: true,
}));

vi.mock("../kernel/auth/zitadel/management", () => ({
  warmManagementToken: async () => {
    warm.managementCalls += 1;
    if (!warm.management) throw new Error("the test did not script the management warm");
    return warm.management();
  },
}));

vi.mock("../platform/edge-assertion", () => ({
  warmEdgeAssertionKeys: async () => {
    warm.edgeCalls += 1;
    return warm.edgeResult;
  },
}));

import { registry } from "../kernel/runtime/metrics";
import { warmBootCaches } from "./boot-warm";

describe("warmBootCaches (BUG-ADMIN-1)", () => {
  it("warms both caches without awaiting them at boot", () => {
    warm.management = async () => ({ ok: true, latencyMs: 12 });
    warm.managementCalls = 0;
    warm.edgeCalls = 0;

    // Returns synchronously: boot does not wait on either dependency.
    expect(warmBootCaches()).toBeUndefined();
    expect(warm.managementCalls).toBe(1);
    expect(warm.edgeCalls).toBe(1);
  });

  it("counts a failed token warm under its named site instead of failing boot", async () => {
    const cause = new Error("ZITADEL management token failed: 503");
    warm.management = async () => ({ ok: false, latencyMs: 431, error: cause });
    warm.edgeResult = false;

    expect(() => warmBootCaches()).not.toThrow();

    await vi.waitFor(async () => {
      const exposition = await registry.metrics();
      expect(exposition).toMatch(
        /noname_swallowed_failures_total\{site="bootstrap\.management-token-warm"\} [1-9]\d*/,
      );
    });
  });
});
