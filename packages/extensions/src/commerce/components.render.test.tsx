import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Hero } from "./components";

/**
 * EXT-12: "rendering … still untested". The extension host question is settled (EXT-01: no host, extensions stay disabled), so the render path that remains is the
 * local one — an extension component receiving props and producing markup. `Hero` is the honest subject for it: a pure function of its props, no hooks, no store.
 *
 * Rendering server-side keeps this a unit test: no jsdom, no browser, and the assertion is on real markup rather than on a mock's call log.
 */
const render = (props: Record<string, unknown>) =>
  renderToStaticMarkup(
    <Hero props={{ title: "Summer sale", ...props } as never} emit={undefined as never} />,
  );

describe("extension component rendering", () => {
  it("renders the title, subtitle and call to action from props", () => {
    const html = render({
      title: "Blue Sneakers",
      subtitle: "Leather, canvas, either",
      ctaText: "Shop now",
    });

    expect(html).toContain("Blue Sneakers");
    expect(html).toContain("Leather, canvas, either");
    expect(html).toContain("Shop now");
    expect(html).toContain("<button");
  });

  it("omits the optional parts when the props are absent, rather than rendering empty elements", () => {
    const html = render({ title: "Blue Sneakers", subtitle: null, ctaText: null, image: null });

    expect(html).toContain("Blue Sneakers");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<img");
    // No empty paragraph where the subtitle would be: absence is not the same as an empty string.
    expect(html).not.toContain("<p class=");
  });

  it("renders the image with an alt that falls back to the title", () => {
    const html = render({ title: "Blue Sneakers", image: "https://cdn.example/sneakers.jpg" });

    expect(html).toContain('src="https://cdn.example/sneakers.jpg"');
    expect(html).toContain('alt="Blue Sneakers"');
  });
});
