import { describe, expect, it } from "vitest";
import { isRetryableProviderError, providerCandidates } from "./delivery";

describe("isRetryableProviderError", () => {
  it("treats 5xx and 429 as retryable", () => {
    expect(isRetryableProviderError(new Error("Resend send failed (503): upstream"))).toBe(true);
    expect(isRetryableProviderError(new Error("Postmark send failed (500): oops"))).toBe(true);
    expect(isRetryableProviderError(new Error("SES send failed (429): slow down"))).toBe(true);
  });

  it("treats 4xx as permanent — a bad address fails the same way everywhere", () => {
    expect(isRetryableProviderError(new Error("Sendgrid send failed (400): invalid to"))).toBe(
      false,
    );
    expect(isRetryableProviderError(new Error("Mailgun send failed (422): rejected"))).toBe(false);
    expect(isRetryableProviderError(new Error("domain not verified"))).toBe(false);
  });

  it("recognises network-class failures", () => {
    expect(isRetryableProviderError(new Error("fetch failed"))).toBe(true);
    expect(isRetryableProviderError(new Error("socket hang up"))).toBe(true);
    expect(isRetryableProviderError(new Error("connect ECONNRESET 1.2.3.4:443"))).toBe(true);
    expect(isRetryableProviderError(new Error("The operation timed out"))).toBe(true);
  });
});

describe("providerCandidates", () => {
  it("keeps the primary first and removes duplicates", () => {
    expect(providerCandidates("resend", ["ses", "postmark"])).toEqual([
      "resend",
      "ses",
      "postmark",
    ]);
    expect(providerCandidates("resend", ["ses", "resend", "ses"])).toEqual(["resend", "ses"]);
  });

  it("handles a tenant with no failover configured", () => {
    expect(providerCandidates("resend", [])).toEqual(["resend"]);
  });
});
