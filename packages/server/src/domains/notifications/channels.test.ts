import { describe, expect, it } from "vitest";
import {
  isSafeDeepLink,
  NOTIFICATION_SMS_MAX_CHARS,
  parseChannelContent,
  renderChannelText,
  truncateSms,
} from "./email-template";

describe("parseChannelContent", () => {
  it("keeps a complete map", () => {
    expect(
      parseChannelContent({
        sms: { body: "Order {{orderRef}} shipped" },
        in_app: { title: "Shipped", body: "Track it", deepLink: "/orders/42" },
        push: { title: "On its way", body: "Order {{orderRef}}" },
      }),
    ).toEqual({
      sms: { body: "Order {{orderRef}} shipped" },
      in_app: { title: "Shipped", body: "Track it", deepLink: "/orders/42" },
      push: { title: "On its way", body: "Order {{orderRef}}" },
    });
  });

  it("drops a channel with an unsafe or absolute deep link", () => {
    const parsed = parseChannelContent({
      push: { title: "T", body: "B", deepLink: "https://evil.example" },
      in_app: { title: "T", body: "B", deepLink: "//evil.example" },
    });
    expect(parsed).toBeUndefined();
  });

  it("drops an empty title or body rather than sending a blank notification", () => {
    expect(parseChannelContent({ push: { title: "  ", body: "B" } })).toBeUndefined();
    expect(parseChannelContent({ in_app: { title: "T", body: "" } })).toBeUndefined();
  });

  it("returns undefined for missing or malformed input", () => {
    expect(parseChannelContent(undefined)).toBeUndefined();
    expect(parseChannelContent([])).toBeUndefined();
    expect(parseChannelContent({ sms: {} })).toBeUndefined();
  });
});

describe("renderChannelText", () => {
  it("substitutes the same {{var}} syntax as the email subject", () => {
    expect(
      renderChannelText("Order {{orderRef}} → {{ trackingUrl }}", {
        orderRef: "A-1",
        trackingUrl: "/t/9",
      }),
    ).toBe("Order A-1 → /t/9");
  });

  it("renders an unknown variable as empty rather than printing the placeholder", () => {
    expect(renderChannelText("Hi {{name}}", {})).toBe("Hi ");
  });
});

describe("truncateSms", () => {
  it("stays inside the limit and ends at a word boundary", () => {
    const text = "word ".repeat(100);
    const result = truncateSms(text);
    expect(result.length).toBeLessThanOrEqual(NOTIFICATION_SMS_MAX_CHARS);
    expect(result.endsWith("…")).toBe(true);
    expect(result).not.toContain("wor…");
  });

  it("leaves a short message untouched", () => {
    expect(truncateSms("short")).toBe("short");
  });
});

describe("isSafeDeepLink", () => {
  it("accepts paths and rejects absolute or protocol-relative URLs", () => {
    expect(isSafeDeepLink("/orders/42")).toBe(true);
    expect(isSafeDeepLink("orders/42")).toBe(false);
    expect(isSafeDeepLink("//cdn.example")).toBe(false);
    expect(isSafeDeepLink("https://example.com")).toBe(false);
  });
});
