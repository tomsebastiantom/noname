import { readFileSync } from "node:fs";
import { adminComponentSchemas, coreComponentSchemas } from "@noname/catalog";
import { describe, expect, it } from "vitest";

/**
 * CAT-08: nothing compared the schemas the catalogue publishes with the components the renderer registers. `EditorSaveBar`
 * was registered with no schema — a component the editor could place whose props nothing described — and the only way that
 * surfaced was by hand.
 *
 * The registries are React objects, so this reads their source: the entries are either shorthand (`GridBase,`) or aliased
 * (`EditorSaveBar: SaveBar,`).
 */
function componentKeysIn(file: string, exportName: string): string[] {
  const source = readFileSync(file, "utf8");
  const start = source.indexOf(`export const ${exportName} = {`);
  if (start < 0) return [];
  const end = source.indexOf("\n};", start);
  const body = source.slice(start, end < 0 ? undefined : end);
  return body
    .split("\n")
    .map((line) => /^\s{2}(\w+)[,:]/.exec(line)?.[1])
    .filter((key): key is string => Boolean(key));
}

describe("catalog and renderer agree", () => {
  it("every storefront core schema has a registered component", () => {
    const registered = componentKeysIn("packages/client/src/core/components.tsx", "coreComponents");
    const missing = Object.keys(coreComponentSchemas).filter((type) => !registered.includes(type));

    expect(missing).toEqual([]);
  });

  it("every admin schema has a registered component", () => {
    const registered = componentKeysIn("packages/client/src/admin/registry.ts", "adminComponents");
    const missing = Object.keys(adminComponentSchemas).filter((type) => !registered.includes(type));

    expect(missing).toEqual([]);
  });

  it("does not register a component the catalogue cannot describe", () => {
    // The direction that produced the finding: a component in the editor registry with no schema.
    const registered = componentKeysIn(
      "packages/client/src/editor/registry.ts",
      "editorComponentMap",
    );
    const editorSchemas = readFileSync("packages/catalog/src/editor-components.ts", "utf8");
    const declared = new Set(
      [...editorSchemas.matchAll(/^ {2}(\w+): \{/gm)].map((match) => match[1] as string),
    );

    const undescribed = registered.filter((type) => !declared.has(type));
    expect(undescribed).toEqual([]);
    // `SaveBar` is rendered by the shell directly and takes callbacks a spec cannot carry; claiming it as a catalog
    // component was the defect.
    expect(readFileSync("packages/client/src/editor/registry.ts", "utf8")).not.toMatch(
      /EditorSaveBar:/,
    );
  });
});
