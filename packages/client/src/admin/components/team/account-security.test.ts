import { describe, expect, it } from "vitest";
import { accountSecurityStep } from "./AccountSecurityForm";

describe("account security MFA state", () => {
  it("offers enrollment only for a known not-enrolled state", () => {
    expect(accountSecurityStep(false)).toBe("idle");
  });

  it("shows enabled only for a known enrolled state", () => {
    expect(accountSecurityStep(true)).toBe("enabled");
  });

  it("shows unknown, not enrollment, when the factors read failed", () => {
    expect(accountSecurityStep(null)).toBe("unknown");
    expect(accountSecurityStep(undefined)).toBe("unknown");
  });
});
