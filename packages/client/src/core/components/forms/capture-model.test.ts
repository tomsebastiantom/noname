import type { RenderCaptureSettingsDto } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import {
  currencyFractionDigits,
  fileAnswerSummary,
  formatMoney,
  maxFilesOf,
  partialNoticeText,
  paymentRedirect,
  paymentSummary,
  uploadPolicyOf,
} from "./capture-model";

const fileField = {
  key: "cv",
  type: "file" as const,
  label: "Your CV",
  file: { maxBytes: 2 * 1024 * 1024, allowedMimes: ["image/png"] },
};

const paymentField = {
  key: "deposit",
  type: "payment" as const,
  label: "Deposit",
  price: { amountMinor: 2500, currency: "usd", label: "Booking" },
};

function capture(
  overrides: Partial<RenderCaptureSettingsDto["partial"]> = {},
): RenderCaptureSettingsDto {
  return {
    partial: { enabled: true, notice: null, retentionDays: 30, ...overrides },
    captcha: null,
  };
}

describe("capture model", () => {
  it("derives the upload policy from the field, clamped to the platform maximum", () => {
    expect(uploadPolicyOf(fileField)).toEqual({
      maxBytes: 2 * 1024 * 1024,
      allowedMimes: ["image/png"],
    });
    const unbounded = uploadPolicyOf({ ...fileField, file: { maxBytes: 512 * 1024 * 1024 } });
    // 25 MB is the platform ceiling: a field may configure *down*, never up.
    expect(unbounded.maxBytes).toBe(25 * 1024 * 1024);
    expect(maxFilesOf(fileField)).toBe(25);
  });

  it("never renders an enabled partial capture without a notice", () => {
    expect(partialNoticeText(capture())).toBe(
      "Your answers are saved as you go (for 30 days) so you can come back and finish.",
    );
    expect(partialNoticeText(capture({ notice: "We save your progress." }))).toBe(
      "We save your progress.",
    );
    // Off means nothing is rendered at all.
    expect(partialNoticeText(capture({ enabled: false }))).toBeNull();
  });

  it("shows the price the frozen contract pins, not a formatted guess", () => {
    expect(paymentSummary(paymentField)).toContain("25.00");
    expect(paymentSummary(paymentField)).toContain("Booking");
    // The exponent comes from the currency, not a hard-coded /100: JPY has none, KWD has three.
    expect(currencyFractionDigits("USD")).toBe(2);
    expect(currencyFractionDigits("JPY")).toBe(0);
    expect(currencyFractionDigits("KWD")).toBe(3);
    expect(formatMoney(2500, "JPY")).toContain("2,500");
    expect(formatMoney(2500, "JPY")).not.toContain(".");
    expect(formatMoney(1050, "USD")).toContain("10.50");
    expect(paymentSummary({ ...paymentField, price: undefined })).toBe("");
  });

  it("only sends the browser to the provider when the submit returned a URL", () => {
    expect(
      paymentRedirect({
        submissionId: "s",
        status: "awaiting_payment",
        ending: null,
        computed: {},
        payment: {
          provider: "stripe",
          checkoutId: "cs_1",
          amountMinor: 2500,
          currency: "USD",
          redirectUrl: "https://pay.example/1",
        },
      }),
    ).toBe("https://pay.example/1");
    expect(
      paymentRedirect({ submissionId: "s", status: "submitted", ending: null, computed: {} }),
    ).toBeNull();
  });

  it("summarises a stored file answer as references, not bytes", () => {
    expect(
      fileAnswerSummary({
        assets: [{ assetId: "a1", fileName: "cv.pdf", mimeType: "application/pdf", bytes: 12 }],
      }),
    ).toEqual(["cv.pdf (12 B)"]);
    expect(fileAnswerSummary(null)).toEqual([]);
    expect(fileAnswerSummary({ assets: [] })).toEqual([]);
  });
});
