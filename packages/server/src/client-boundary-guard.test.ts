import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * CLI-08: one boundary in 291 files, and it guarded the editor's content pane. A throwing spec block anywhere else
 * unmounted the whole application — including the admin chrome and the "back to site" affordance.
 */
describe("render boundaries", () => {
  const root = new URL("../../client/src/", import.meta.url);

  it("boundary component offers a way out, not a blank document", () => {
    const boundary = readFileSync(new URL("platform/surface-boundary.tsx", root), "utf8");
    const labels = readFileSync(
      new URL("../../layout-defaults/src/labels.ts", import.meta.url),
      "utf8",
    );
    expect(boundary).toMatch(/getDerivedStateFromError/);
    expect(boundary).toMatch(/surfaceBoundaryLabels\.backToSiteLabel/);
    expect(labels).toMatch(/backToSiteLabel: "Back to site"/);
    expect(boundary).toMatch(/window\.location\.reload/);
  });

  it("each surface in main.tsx is bounded", () => {
    const main = readFileSync(new URL("main.tsx", root), "utf8");
    expect(main).toMatch(/<SurfaceBoundary surface="admin">/);
    expect(main).toMatch(/<SurfaceBoundary surface="storefront">/);
  });

  it("the storefront path has a Suspense owner with a fallback", () => {
    const main = readFileSync(new URL("main.tsx", root), "utf8");
    // The `loading` boolean covers data loading; it does not give a lazy surface a fallback.
    expect(main).toMatch(/<Suspense[\s\S]*?\{\s*mainContent\s*\}/);
  });

  it("the catalog renderer is bounded inside the shell", () => {
    const shell = readFileSync(new URL("platform/catalog-ui-shell.tsx", root), "utf8");
    expect(shell).toMatch(/<SurfaceBoundary surface="catalog-renderer">/);
  });
});
