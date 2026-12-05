import { describe, expect, it } from "vitest";
import {
  embedScriptSnippet,
  iframeSnippet,
  jsAttributeString,
  jsString,
  popupSnippet,
} from "./snippets";

/**
 * The share snippets (RFC-FORM-003 §5.1) — the HTML half of distribution, tested for the two things that make an embed
 * work rather than merely render:
 *
 * - the iframe snippet **ships its own listener**, or the form's success redirect posts into nothing;
 * - the listener only accepts a message from that iframe and from the form's own origin (baked into `data-origin`), so
 *   an unrelated frame cannot navigate the host page.
 */

const FORM_ID = "11111111-1111-4111-8111-111111111111";
const ORIGIN = "https://yogastore.example";
const EMBED_URL = `${ORIGIN}/f/spring-intake?mode=embed`;
const POPUP_URL = `${ORIGIN}/f/spring-intake?mode=popup`;

describe("iframeSnippet", () => {
  const snippet = iframeSnippet({ url: EMBED_URL, origin: ORIGIN, formId: FORM_ID });

  it("renders an iframe with the attributes an embed needs", () => {
    expect(snippet).toContain(`<iframe id="noname-form-${FORM_ID}"`);
    expect(snippet).toContain(`src="${EMBED_URL}"`);
    expect(snippet).toContain(`data-origin="${ORIGIN}"`);
    expect(snippet).toContain('title="Form"');
    expect(snippet).toContain('loading="lazy"');
    expect(snippet).toContain('referrerpolicy="strict-origin-when-cross-origin"');
  });

  it("ships the redirect listener, and binds it to this iframe and this origin", () => {
    // Without this script the success redirect is a message nobody reads (the P1 this test pins).
    expect(snippet).toContain("<script>");
    expect(snippet).toContain("addEventListener");
    expect(snippet).toContain("noname.form.redirect");
    expect(snippet).toContain("e.source!==f.contentWindow");
    expect(snippet).toContain("e.origin!==f.dataset.origin");
    // The redirect is followed only when it is an absolute http(s) URL.
    expect(snippet).toContain("^https?:");
    expect(snippet).toContain("window.location.assign(d.url)");
  });

  it("cannot be tricked into ending its own script block", () => {
    const hostile = iframeSnippet({
      url: `${ORIGIN}/f/x</script><script>alert(1)</script>`,
      origin: ORIGIN,
      formId: FORM_ID,
    });
    expect(hostile).not.toContain("</script><script>alert(1)");
    expect(hostile.match(/<\/script>/g)).toHaveLength(1);
  });
});

describe("popupSnippet", () => {
  it("opens a named, sized window so a re-trigger reuses one popup", () => {
    const snippet = popupSnippet({ url: POPUP_URL, origin: ORIGIN, formId: FORM_ID });
    expect(snippet.startsWith("<button ")).toBe(true);
    expect(snippet).toContain(`window.open('${POPUP_URL}', 'noname-form-${FORM_ID}'`);
    expect(snippet).toContain("width=520,height=720");
    expect(snippet).toContain("noopener");
  });
});

describe("embedScriptSnippet", () => {
  it("names the tenant's own origin and the form slug, as the RFC's one-line embed", () => {
    const snippet = embedScriptSnippet({ origin: ORIGIN, slug: "spring-intake" });
    expect(snippet).toBe(
      `<script src="${ORIGIN}/embed.js" data-form="spring-intake" async></script>`,
    );
  });

  it("strips a trailing slash and escapes the slug (it is operator input)", () => {
    const snippet = embedScriptSnippet({
      origin: `${ORIGIN}/`,
      slug: 'x" onload="alert(1)',
    });
    expect(snippet).toContain(`src="${ORIGIN}/embed.js"`);
    expect(snippet).not.toContain('" onload="alert(1)"');
    expect(snippet).toContain("&quot;");
  });
});

describe("string escaping", () => {
  it("escapes JS string literals for script blocks without entity-escaping them", () => {
    // Entities are not decoded inside <script>, so `&amp;` there would corrupt the value.
    expect(jsString("a'b\\c<d>e")).toBe("'a\\'b\\\\c\\x3cd\\x3ee'");
  });

  it("entity-escapes the same literal for an onclick attribute", () => {
    const literal = jsAttributeString("a'b&c");
    expect(literal).toBe("'a\\'b&amp;c'");
    expect(literal.startsWith("'")).toBe(true);
  });
});
