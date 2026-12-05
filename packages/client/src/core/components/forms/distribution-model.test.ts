import { describe, expect, it } from "vitest";
import {
  canCloseWindow,
  formPresentationFromSearch,
  paymentNavigation,
  successNavigation,
} from "./distribution-model";

/**
 * The presentation model behind distribution (RFC-FORM-003 §5.1). The assertions are the two navigation decisions the
 * mode is allowed to change — plus the one it is not: an unknown mode must behave exactly like the canonical page, so
 * a mistyped campaign URL cannot silently change what a shared form does.
 */

describe("formPresentationFromSearch", () => {
  it("reads the canonical page from no mode, an empty string, or an unknown value", () => {
    expect(formPresentationFromSearch("").mode).toBe("page");
    expect(formPresentationFromSearch("?utm_source=newsletter").mode).toBe("page");
    expect(formPresentationFromSearch("?mode=overlay").mode).toBe("page");
    // The RFC's embed is a mode, not a legacy `embed=1` flag: that URL keeps behaving like the canonical page.
    expect(formPresentationFromSearch("?embed=1").mode).toBe("page");
  });

  it("marks embed and popup as embedded, and only popup as closeable", () => {
    expect(formPresentationFromSearch("?mode=embed")).toEqual({
      mode: "embed",
      embedded: true,
      popup: false,
    });
    expect(formPresentationFromSearch("?mode=popup")).toEqual({
      mode: "popup",
      embedded: true,
      popup: true,
    });
    expect(canCloseWindow(formPresentationFromSearch("?mode=embed"))).toBe(false);
    expect(canCloseWindow(formPresentationFromSearch("?mode=popup"))).toBe(true);
  });

  it("accepts a bare search string as well as one with the leading question mark", () => {
    expect(formPresentationFromSearch("mode=embed").embedded).toBe(true);
  });
});

describe("successNavigation", () => {
  it("navigates the canonical page", () => {
    const presentation = formPresentationFromSearch("");
    expect(successNavigation(presentation, "/thanks")).toEqual({ kind: "assign", url: "/thanks" });
  });

  it("asks the host page to navigate for an embedded form, so the iframe does not leave the site", () => {
    const presentation = formPresentationFromSearch("?mode=embed");
    expect(successNavigation(presentation, "/thanks")).toEqual({
      kind: "post-message",
      message: { type: "noname.form.redirect", url: "/thanks" },
    });
  });
});

describe("paymentNavigation", () => {
  it("opens the provider in a tab when framed, and navigates otherwise", () => {
    expect(paymentNavigation(formPresentationFromSearch(""))).toBe("assign");
    expect(paymentNavigation(formPresentationFromSearch("?mode=embed"))).toBe("open-tab");
    expect(paymentNavigation(formPresentationFromSearch("?mode=popup"))).toBe("open-tab");
  });
});
