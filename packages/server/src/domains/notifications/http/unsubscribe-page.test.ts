import { describe, expect, it } from "vitest";
import { renderUnsubscribePage } from "./unsubscribe-page";

describe("unsubscribe page", () => {
  it("asks with a POST form, so a link prefetch cannot unsubscribe anyone", () => {
    const html = renderUnsubscribePage({ outcome: "confirm", token: "abc.def" });
    expect(html).toContain('method="post"');
    expect(html).toContain("/api/notifications/unsubscribe/abc.def");
    expect(html).toContain("Order and account emails are unaffected");
  });

  it("says what happened, and escapes the address", () => {
    const html = renderUnsubscribePage({
      outcome: "done",
      token: "abc.def",
      email: "<script>alert(1)</script>@example.com",
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("You're unsubscribed");
  });
});
