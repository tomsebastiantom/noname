import { describe, expect, it, vi } from "vitest";
import { dntRequested, gpcRequested, trackingForbidden } from "./privacy";

/**
 * BSDK-02: DNT and GPC were folded into one function, so `privacy.respectGPC` had no effect in either direction, and the
 * platform's own wiring passed `respectDNT: false` — which turned the only privacy gate off.
 */
function stubNavigator(properties: Record<string, unknown>): void {
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0", ...properties });
}

describe("privacy signals", () => {
  it("reads DNT and GPC separately", () => {
    stubNavigator({ doNotTrack: "1" });
    expect(dntRequested()).toBe(true);
    expect(gpcRequested()).toBe(false);

    stubNavigator({ globalPrivacyControl: true });
    expect(dntRequested()).toBe(false);
    expect(gpcRequested()).toBe(true);

    stubNavigator({});
    expect(dntRequested()).toBe(false);
    expect(gpcRequested()).toBe(false);
    vi.unstubAllGlobals();
  });

  it("forbids tracking for either signal by default", () => {
    stubNavigator({ globalPrivacyControl: true });
    // The historical default: a legal opt-out is respected unless the caller explicitly says otherwise.
    expect(trackingForbidden()).toBe(true);
    expect(trackingForbidden({ respectGPC: false })).toBe(false);
    vi.unstubAllGlobals();
  });

  it("lets a caller honour one signal without the other", () => {
    stubNavigator({ globalPrivacyControl: true });

    // Honouring GPC while ignoring DNT was impossible when they were one function.
    expect(trackingForbidden({ respectDNT: false })).toBe(true);
    expect(trackingForbidden({ respectGPC: false })).toBe(false);
    vi.unstubAllGlobals();
  });

  it("does not treat a missing navigator as an opt-out of a specific signal", () => {
    vi.unstubAllGlobals();
    expect(dntRequested()).toBe(false);
    expect(gpcRequested()).toBe(false);
  });
});
