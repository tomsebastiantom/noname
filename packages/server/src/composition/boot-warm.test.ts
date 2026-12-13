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
  /** Per-call answers, consumed in order; falls back to `edgeResult` once empty. */
  edgeScript: [] as boolean[],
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
    return warm.edgeScript.shift() ?? warm.edgeResult;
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
    warm.edgeScript = [true, true, true, true];

    expect(() => warmBootCaches({ edgeRetryDelaysMs: [0, 0] })).not.toThrow();

    await vi.waitFor(async () => {
      const exposition = await registry.metrics();
      expect(exposition).toMatch(
        /noname_swallowed_failures_total\{site="bootstrap\.management-token-warm"\} [1-9]\d*/,
      );
    });
  });

  /**
   * The dev stack boots the API before the edge, so the first edge-JWKS attempt is *always* refused. A single
   * attempt printed a stack trace on every start; the scheduled retry turns that into one line, and must stop as
   * soon as the edge answers (the warm is a convenience, not a poller).
   */
  it("retries the edge warm on the schedule and reports once when it never succeeds", async () => {
    warm.management = async () => ({ ok: true, latencyMs: 1 });
    warm.edgeCalls = 0;
    warm.edgeScript = [];
    warm.edgeResult = false;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      warmBootCaches({ edgeRetryDelaysMs: [0, 0] });

      await vi.waitFor(() => expect(warm.edgeCalls).toBe(3));
      await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
      expect(String(warn.mock.calls[0]?.[0])).toContain("fail closed");
    } finally {
      warn.mockRestore();
      warm.edgeResult = true;
    }
  });

  it("stops retrying as soon as the edge answers", async () => {
    warm.management = async () => ({ ok: true, latencyMs: 1 });
    warm.edgeCalls = 0;
    warm.edgeScript = [false, true];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      warmBootCaches({ edgeRetryDelaysMs: [0, 0, 0, 0] });

      await vi.waitFor(() => expect(warm.edgeCalls).toBe(2));
      expect(warn).not.toHaveBeenCalled();
      // A retry that works is not an event: the warm prints nothing. Reachability is reported by
      // `edge-assertion` as a state change, the only place that can tell an outage from a slow start.
      expect(info.mock.calls.some(([line]) => String(line).includes("JWKS"))).toBe(false);
      // No third call: success ends the schedule.
      await new Promise((r) => setTimeout(r, 20));
      expect(warm.edgeCalls).toBe(2);
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  });
});
