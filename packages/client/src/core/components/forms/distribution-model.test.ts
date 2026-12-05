import { describe, expect, it } from "vitest";
import {
  canCloseWindow,
  formPresentationFromSearch,
  hostOriginFromReferrer,
  type NavigationContext,
  paymentNavigation,
  successNavigation,
} from "./distribution-model";

/**
 * The presentation model behind distribution (RFC-FORM-003 §5.1). The assertions are the two navigation decisions the
 * mode is allowed to change — plus the two it is not: an unknown mode must behave exactly like the canonical page, and
 * a popup or a directly-opened embed is top-level, so it navigates itself rather than posting into nothing.
 */

const topLevel: NavigationContext = { framed: false, hostOrigin: "https://site.example" };
const framed: NavigationContext = { framed: true, hostOrigin: "https://site.example" };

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

describe("hostOriginFromReferrer", () => {
  it("takes the origin, not the path, because strict-origin-when-cross-origin sends only that", () => {
    expect(hostOriginFromReferrer("https://site.example/pricing?utm=x")).toBe(
      "https://site.example",
    );
    expect(hostOriginFromReferrer("http://localhost:4321/")).toBe("http://localhost:4321");
  });

  it("answers null rather than inventing an origin", () => {
    expect(hostOriginFromReferrer("")).toBeNull();
    expect(hostOriginFromReferrer(null)).toBeNull();
    expect(hostOriginFromReferrer("not a url")).toBeNull();
    expect(hostOriginFromReferrer("javascript:alert(1)")).toBeNull();
  });
});

describe("successNavigation", () => {
  it("navigates the canonical page", () => {
    expect(successNavigation("/thanks", topLevel)).toEqual({ kind: "assign", url: "/thanks" });
  });

  it("navigates a popup itself, because a script-opened window is top-level", () => {
    // The mode says "popup" but the document is not framed: posting would target a parent that is the window itself.
    expect(successNavigation("/thanks", topLevel)).toEqual({ kind: "assign", url: "/thanks" });
  });

  it("asks the framed host to navigate, to the host's own origin (never `*`)", () => {
    expect(successNavigation("https://yogastore.example/f/x/thanks", framed)).toEqual({
      kind: "post-message",
      message: {
        type: "noname.form.redirect",
        url: "https://yogastore.example/f/x/thanks",
      },
      targetOrigin: "https://site.example",
    });
  });

  it("posts nothing when the frame's host origin is unknown", () => {
    expect(successNavigation("/thanks", { framed: true, hostOrigin: null })).toEqual({
      kind: "none",
      reason: "framed-without-host-origin",
    });
  });
});

describe("paymentNavigation", () => {
  it("opens the provider in a tab when framed, and navigates otherwise", () => {
    expect(paymentNavigation(topLevel)).toBe("assign");
    expect(paymentNavigation(framed)).toBe("open-tab");
  });
});
