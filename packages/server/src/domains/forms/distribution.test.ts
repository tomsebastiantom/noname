import { describe, expect, it } from "vitest";
import { formDistribution, formEntryPath, formQrPath } from "./distribution";

/**
 * Distribution entry points (RFC-FORM-003 §5.1).
 *
 * The property under test is the one the RFC's program rule 2 states: every entry point is the **same** form path, so
 * there is one slug → one published revision behind all of them. The mode is a query key, not a second route, and the
 * snippets are built here so an operator cannot hand-assemble an iframe that drops `referrerpolicy`.
 */

const FORM_ID = "11111111-1111-4111-8111-111111111111";

describe("formEntryPath", () => {
  it("keeps the canonical URL exactly as the RFC names it", () => {
    expect(formEntryPath("spring-intake", "page")).toBe("/f/spring-intake");
  });

  it("selects the embed and popup presentations with one query key, not a second route", () => {
    expect(formEntryPath("spring-intake", "embed")).toBe("/f/spring-intake?mode=embed");
    expect(formEntryPath("spring-intake", "popup")).toBe("/f/spring-intake?mode=popup");
  });

  it("encodes a slug that would otherwise break a URL", () => {
    expect(formEntryPath("spring intake", "page")).toBe("/f/spring%20intake");
  });
});

describe("formDistribution", () => {
  const distribution = formDistribution({
    formId: FORM_ID,
    slug: "spring-intake",
    revision: 3,
    origin: "https://yogastore.example/",
  });

  it("returns absolute URLs for all three entries and the revision they resolve to", () => {
    expect(distribution.canonical).toEqual({
      path: "/f/spring-intake",
      url: "https://yogastore.example/f/spring-intake",
    });
    expect(distribution.embed.url).toBe("https://yogastore.example/f/spring-intake?mode=embed");
    expect(distribution.popup.url).toBe("https://yogastore.example/f/spring-intake?mode=popup");
    // The trailing slash on the origin is not doubled.
    expect(distribution.canonical.url).not.toContain(".example//");
    expect(distribution.revision).toBe(3);
  });

  it("builds an iframe snippet with the attributes that make an embed safe", () => {
    expect(distribution.iframeSnippet).toContain(
      'src="https://yogastore.example/f/spring-intake?mode=embed"',
    );
    expect(distribution.iframeSnippet).toContain('title="Form"');
    expect(distribution.iframeSnippet).toContain('loading="lazy"');
    expect(distribution.iframeSnippet).toContain(
      'referrerpolicy="strict-origin-when-cross-origin"',
    );
    expect(distribution.iframeSnippet.startsWith("<iframe ")).toBe(true);
    expect(distribution.iframeSnippet.endsWith("</iframe>")).toBe(true);
  });

  it("builds a popup snippet that reuses one named window", () => {
    expect(distribution.popupSnippet).toContain(
      `window.open('https://yogastore.example/f/spring-intake?mode=popup', 'noname-form-${FORM_ID}'`,
    );
    expect(distribution.popupSnippet).toContain("noopener");
    expect(distribution.popupSnippet.startsWith("<button ")).toBe(true);
  });

  it("escapes a slug that would otherwise close the snippet's string", () => {
    const hostile = formDistribution({
      formId: FORM_ID,
      slug: "it's-a-form",
      revision: 1,
      origin: "https://yogastore.example",
    });
    // `encodeURIComponent` leaves the apostrophe alone, so the snippet's JS string must escape it itself.
    expect(hostile.popupSnippet).toContain("it\\'s-a-form");
    expect(hostile.iframeSnippet).toContain("it's-a-form");
    expect(hostile.popupSnippet).not.toContain("', 'it's");
  });

  it("points the QR at the same three URLs, through the SVG route", () => {
    expect(distribution.qr.canonical).toBe(
      `https://yogastore.example${formQrPath(FORM_ID, "canonical")}`,
    );
    expect(distribution.qr.canonical).toContain("/api/forms/");
    expect(distribution.qr.canonical).toContain("target=canonical");
    expect(distribution.qr.embed).toContain("target=embed");
    expect(distribution.qr.popup).toContain("target=popup");
  });
});
