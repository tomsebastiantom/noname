import { describe, expect, it } from "vitest";
import { formDistribution, formEntryPath, formQrPath } from "./distribution";

/**
 * Distribution entry points (RFC-FORM-003 §5.1).
 *
 * The property under test is the one the RFC's program rule 2 states: every entry point is the **same** form path, so
 * there is one slug → one published revision behind all of them. The mode is a query key, not a second route.
 *
 * This module composes links only — markup is the HTTP layer's (`http/snippets.ts`), which is why these assertions are
 * about addresses, not about an iframe template.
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
  const links = formDistribution({
    formId: FORM_ID,
    slug: "spring-intake",
    revision: 3,
    origin: "https://yogastore.example/",
  });

  it("returns absolute URLs for all three entries and the revision they resolve to", () => {
    expect(links.canonical).toEqual({
      path: "/f/spring-intake",
      url: "https://yogastore.example/f/spring-intake",
    });
    expect(links.embed.url).toBe("https://yogastore.example/f/spring-intake?mode=embed");
    expect(links.popup.url).toBe("https://yogastore.example/f/spring-intake?mode=popup");
    // The trailing slash on the origin is not doubled.
    expect(links.canonical.url).not.toContain(".example//");
    expect(links.revision).toBe(3);
    // The origin is carried so the route can bake it into the snippet's `data-origin`.
    expect(links.origin).toBe("https://yogastore.example");
  });

  it("points the QR at the same three URLs, through the SVG route", () => {
    expect(links.qr.canonical).toBe(`https://yogastore.example${formQrPath(FORM_ID, "canonical")}`);
    expect(links.qr.canonical).toContain("/api/forms/");
    expect(links.qr.canonical).toContain("target=canonical");
    expect(links.qr.embed).toContain("target=embed");
    expect(links.qr.popup).toContain("target=popup");
  });

  it("is escaping-neutral: the URL keeps the slug's percent-encoding and nothing else is interpreted", () => {
    const hostile = formDistribution({
      formId: FORM_ID,
      slug: "it's-a-form",
      revision: 1,
      origin: "https://yogastore.example",
    });
    // The link is a URL, not markup: an apostrophe is a legal path character and encodeURIComponent leaves it alone;
    // the snippet layer is where it becomes a JS string literal, and that is tested there.
    expect(hostile.canonical.url).toBe("https://yogastore.example/f/it's-a-form");
  });
});
