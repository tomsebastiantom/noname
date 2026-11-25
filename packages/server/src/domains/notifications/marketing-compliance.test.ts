import { describe, expect, it } from "vitest";
import { applyMarketingEmailCompliance } from "./marketing-compliance";

describe("applyMarketingEmailCompliance", () => {
  const prefsUrl = "http://yogastore.localhost:5173/account/communication-preferences";
  const unsubscribeUrl = "http://yogastore.localhost:5173/api/notifications/unsubscribe/abc.def";

  it("uses the per-recipient URL for one-click when one is available", () => {
    const result = applyMarketingEmailCompliance(
      { subject: "Sale", html: "<p>Hi</p>", text: "Hi" },
      { prefsUrl, unsubscribeUrl },
    );

    expect(result.headers["List-Unsubscribe"]).toBe(`<${unsubscribeUrl}>`);
    expect(result.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(result.html).toContain(unsubscribeUrl);
    expect(result.html).toContain(prefsUrl);
    expect(result.text).toContain(unsubscribeUrl);
  });

  it("never claims one-click without a per-recipient URL", () => {
    const result = applyMarketingEmailCompliance(
      { subject: "Sale", html: "<p>Hi</p>", text: "Hi" },
      { prefsUrl },
    );

    expect(result.headers["List-Unsubscribe"]).toBe(`<${prefsUrl}>`);
    // A shared, login-walled page cannot honour a POST; promising it is worse than omitting it.
    expect(result.headers["List-Unsubscribe-Post"]).toBeUndefined();
  });
});
