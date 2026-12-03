import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { catalogComponentTypes } from "@noname/catalog";
import { describe, expect, it } from "vitest";

/**
 * The guard CAT-02 was missing: **a component that exists in the catalogue must not declare its props by hand.**
 *
 * The finding was that extension and admin components restated their catalogue schemas, so a prop rename in the catalogue (which happened: `ctaLabel` → `ctaText`)
 * compiled everywhere and broke at render. The rule is now structural rather than a count: hand-written prop types are fine for internal UI — task columns, registry
 * cards, definition panels — and are a regression for anything the catalogue defines, because that component's props are what a layout document supplies.
 *
 * Lives in the server package for the same reason the other cross-package guards do: it reads other packages' source as text, and a browser package's tsconfig has no
 * node types.
 */
const SOURCES = ["packages/extensions/src", "packages/client/src/admin"];
const catalogue = new Set(catalogComponentTypes());

function files(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files(full, found);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) found.push(full);
  }
  return found;
}

/** `type FooProps = {` where `Foo` is a catalogue component name. */
function handWrittenCatalogueProps(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const declared = [...source.matchAll(/^type (\w+)Props = \{$/gm)].map(
    (match) => match[1] as string,
  );
  return declared.filter((name) => catalogue.has(name));
}

describe("catalogue component props", () => {
  it("are derived from the catalogue, never restated by hand", () => {
    const offenders = SOURCES.flatMap((root) =>
      files(root).flatMap((file) =>
        handWrittenCatalogueProps(file).map((name) => `${file}: ${name}Props`),
      ),
    );

    expect(offenders).toEqual([]);
  });
});
