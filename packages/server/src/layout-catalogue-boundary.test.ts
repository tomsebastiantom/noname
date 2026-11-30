import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * LAY-05 invariant: this package holds only entries every org needs. The demo page and the commerce fixture used to
 * live here, which made a change to a demo a change to a package the server imports.
 */
describe("layout catalogue boundary", () => {
  const catalogue = readFileSync(
    new URL("../../layout-defaults/src/specs.ts", import.meta.url),
    "utf8",
  );

  it("ships no demo or fixture page", () => {
    for (const name of ["demoSpec", "commerceSpec", "platformDemoSpec"]) {
      expect(catalogue).not.toContain(`export const ${name}`);
    }
  });

  it("keeps the product specs it is for", () => {
    for (const name of [
      "loginSpec",
      "homeDefaultSpec",
      "adminShellSpec",
      "visualEditorShellSpec",
    ]) {
      expect(catalogue).toContain(`export const ${name}`);
    }
  });

  it("does not depend on the seeder", () => {
    const pkg = JSON.parse(
      readFileSync(new URL("../../layout-defaults/package.json", import.meta.url), "utf8"),
    ) as { dependencies?: Record<string, string> };
    expect(Object.keys(pkg.dependencies ?? {})).not.toContain("@noname/seeding");
  });
});
