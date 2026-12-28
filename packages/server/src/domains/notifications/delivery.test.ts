import { describe, expect, it } from "vitest";
import { ProviderSendError } from "../../kernel/errors/provider-send-error";
import { isRetryableProviderError, providerCandidates } from "./delivery/retry";

describe("isRetryableProviderError", () => {
  it("retries 5xx, 429 and transport failures", () => {
    expect(isRetryableProviderError(new ProviderSendError("resend", 503, "upstream"))).toBe(true);
    expect(isRetryableProviderError(new ProviderSendError("ses", 429, "throttled"))).toBe(true);
    expect(isRetryableProviderError(new ProviderSendError("mailgun", null, "ECONNRESET"))).toBe(
      true,
    );
  });

  it("does not retry a 4xx — a bad address fails the same way everywhere", () => {
    expect(isRetryableProviderError(new ProviderSendError("sendgrid", 400, "invalid to"))).toBe(
      false,
    );
    expect(isRetryableProviderError(new ProviderSendError("postmark", 422, "rejected"))).toBe(
      false,
    );
  });

  it("does not parse the status out of a typed error's message", () => {
    // The status is a field now; a message that happens to contain "(503)" must not change the verdict.
    expect(isRetryableProviderError(new ProviderSendError("brevo", 400, "bad (503) gateway"))).toBe(
      false,
    );
  });

  it("still recognises transport failures from code that has not adopted the type", () => {
    expect(isRetryableProviderError(new Error("fetch failed"))).toBe(true);
    expect(isRetryableProviderError(new Error("The operation timed out"))).toBe(true);
    expect(isRetryableProviderError(new Error("domain not verified"))).toBe(false);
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
