import type { FormDistributionDto } from "@noname/contracts";
import { formSharePanelLabels } from "@noname/layout-defaults";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FormSharePanel } from "./FormSharePanel";

/**
 * The share panel (RFC-FORM-003 §5.1), rendered to static markup in the node environment.
 *
 * What it pins is the operator's copy-paste surface: all three entry points are visible with their absolute URLs, the
 * snippets are the server's (not re-composed here), the QR is shown only when the SVG arrived, and a draft gets an
 * instruction instead of a broken link.
 */

const distribution: FormDistributionDto = {
  formId: "11111111-1111-4111-8111-111111111111",
  slug: "spring-intake",
  revision: 3,
  canonical: {
    path: "/f/spring-intake",
    url: "https://yogastore.example/f/spring-intake",
  },
  embed: {
    path: "/f/spring-intake?mode=embed",
    url: "https://yogastore.example/f/spring-intake?mode=embed",
  },
  popup: {
    path: "/f/spring-intake?mode=popup",
    url: "https://yogastore.example/f/spring-intake?mode=popup",
  },
  iframeSnippet:
    '<iframe src="https://yogastore.example/f/spring-intake?mode=embed" title="Form" loading="lazy" style="width:100%;height:640px;border:0" referrerpolicy="strict-origin-when-cross-origin"></iframe>',
  popupSnippet:
    "<button type=\"button\" onclick=\"window.open('https://yogastore.example/f/spring-intake?mode=popup', 'noname-form-11111111-1111-4111-8111-111111111111', 'width=520,height=720,noopener')\">Open form</button>",
  embedScript:
    '<script src="https://yogastore.example/embed.js" data-form="spring-intake" async></script>',
  qr: {
    canonical:
      "https://yogastore.example/api/forms/11111111-1111-4111-8111-111111111111/distribution/qr.svg?target=canonical",
    embed:
      "https://yogastore.example/api/forms/11111111-1111-4111-8111-111111111111/distribution/qr.svg?target=embed",
    popup:
      "https://yogastore.example/api/forms/11111111-1111-4111-8111-111111111111/distribution/qr.svg?target=popup",
  },
};

describe("FormSharePanel", () => {
  it("shows the canonical link, the embed and the popup with the revision they resolve to", () => {
    const html = renderToStaticMarkup(
      <FormSharePanel labels={formSharePanelLabels} distribution={distribution} />,
    );
    expect(html).toContain("https://yogastore.example/f/spring-intake");
    expect(html).toContain("https://yogastore.example/f/spring-intake?mode=embed");
    expect(html).toContain("https://yogastore.example/f/spring-intake?mode=popup");
    expect(html).toContain("published revision 3");
    expect(html).toContain("same published version");
  });

  it("renders the server's snippets verbatim, in copyable blocks", () => {
    const html = renderToStaticMarkup(
      <FormSharePanel labels={formSharePanelLabels} distribution={distribution} />,
    );
    expect(html).toContain("Inline embed");
    expect(html).toContain("Popup trigger");
    expect(html).toContain("referrerpolicy");
    expect(html).toContain("window.open");
    // RFC §5.1's one-line embed: the script tag the site owner pastes, pointing at the public origin.
    expect(html).toContain("Embed script");
    expect(html).toContain("https://yogastore.example/embed.js");
  });

  it("shows the QR as an inline SVG image when the action fetched it", () => {
    const html = renderToStaticMarkup(
      <FormSharePanel
        labels={formSharePanelLabels}
        distribution={distribution}
        qrSvg={"<svg xmlns='http://www.w3.org/2000/svg'></svg>"}
      />,
    );
    expect(html).toContain("data:image/svg+xml");
    expect(html).toContain("QR code for /f/spring-intake");
  });

  it("omits the QR rather than showing a broken image when it did not load", () => {
    const html = renderToStaticMarkup(
      <FormSharePanel labels={formSharePanelLabels} distribution={distribution} qrSvg={null} />,
    );
    expect(html).not.toContain("<img");
  });

  it("tells the operator to publish instead of handing out a draft link", () => {
    const html = renderToStaticMarkup(
      <FormSharePanel labels={formSharePanelLabels} distribution={null} />,
    );
    expect(html).toContain("Publish the form");
    expect(html).not.toContain("https://");
  });

  it("shows the server's refusal (e.g. FORM_NOT_PUBLISHED) instead of an empty panel", () => {
    const html = renderToStaticMarkup(
      <FormSharePanel
        labels={formSharePanelLabels}
        distribution={null}
        error="this form has never been published"
      />,
    );
    expect(html).toContain("never been published");
    expect(html).toContain('role="alert"');
  });
});
