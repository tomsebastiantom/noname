import { describe, expect, it } from "vitest";
import { overridesInObserve, resolveGateMode } from "./gate-mode";

describe("resolveGateMode", () => {
  it("prefers the tenant setting", () => {
    expect(resolveGateMode("observe", "enforce")).toBe("observe");
    expect(resolveGateMode("enforce", "observe")).toBe("enforce");
  });

  it("falls back to the environment, then to enforce", () => {
    expect(resolveGateMode(undefined, "observe")).toBe("observe");
    expect(resolveGateMode(undefined, "enforce")).toBe("enforce");
    expect(resolveGateMode(undefined, undefined)).toBe("enforce");
  });

  it("ignores nonsense values rather than guessing", () => {
    expect(resolveGateMode("yes", "enforce")).toBe("enforce");
    expect(resolveGateMode(42, "observe")).toBe("observe");
  });
});

describe("overridesInObserve", () => {
  it("records and sends past suppression, consent and the frequency cap, but nothing else", () => {
    expect(overridesInObserve("observe", "suppressed")).toBe(true);
    expect(overridesInObserve("observe", "no_consent")).toBe(true);
    expect(overridesInObserve("observe", "fatigued")).toBe(true);
    expect(overridesInObserve("observe", "test_mode_blocked")).toBe(false);
    expect(overridesInObserve("observe", "no_address")).toBe(false);
  });

  it("never overrides in enforce mode", () => {
    expect(overridesInObserve("enforce", "suppressed")).toBe(false);
    expect(overridesInObserve("enforce", "no_consent")).toBe(false);
  });
});
