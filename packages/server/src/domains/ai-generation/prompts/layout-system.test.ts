import { catalogSchemasFor, storefrontCatalogSchemaGroups } from "@noname/catalog";
import { layoutSpecSchema } from "@noname/contracts";
import { validateLayoutSpec } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import {
  layoutComponentTypes,
  layoutGenerationDevResponse,
  layoutGenerationSystemPrompt,
} from "./layout-system";

function promptTypes(prompt: string): string[] {
  const match =
    /Available component types \(use only these exact type names[^)]*\):\n([^\n]+)/.exec(prompt);
  expect(match).not.toBeNull();
  return (match?.[1] ?? "").split(", ");
}

describe("layoutGenerationSystemPrompt", () => {
  it("derives the spec keys and the storefront component vocabulary from the contract and catalogue", () => {
    const prompt = layoutGenerationSystemPrompt();
    for (const key of Object.keys(layoutSpecSchema.shape)) expect(prompt).toContain(key);

    const types = layoutComponentTypes();
    expect(promptTypes(prompt)).toEqual(types);
    const known = new Set(Object.keys(catalogSchemasFor(storefrontCatalogSchemaGroups())));
    for (const type of types) expect(known.has(type)).toBe(true);
    expect(prompt).toContain("StackBase");
    expect(prompt).toContain("TextBase");
    expect(prompt).not.toContain("- AdminShell");
    expect(prompt).not.toContain("- EditorPalette");
  });

  it("describes the json-render element shape and the child-reference rule", () => {
    const prompt = layoutGenerationSystemPrompt();
    expect(prompt).toMatch(/single JSON object/i);
    expect(prompt).toMatch(/root:/);
    expect(prompt).toMatch(/elements:/);
    expect(prompt).toMatch(/Every child id must exist in elements/i);
    expect(prompt).not.toContain("Use these component types: container, heading");
  });

  it("carries the prop types, required markers and enum values from the component schemas", () => {
    const prompt = layoutGenerationSystemPrompt();
    expect(prompt).toContain('direction: "row"|"column"');
    expect(prompt).toContain("gap: number");
    expect(prompt).toContain('align: "start"|"center"|"end"|"stretch"');
    expect(prompt).toContain("content*: string");
    expect(prompt).toContain('direction*: "horizontal"|"vertical"');
    expect(prompt).toContain('gap*: "none"|"sm"|"md"|"lg"|"xl"');
  });

  it("adds the catalogue vocabulary of enabled extensions and keeps disabled extensions out", () => {
    const base = layoutGenerationSystemPrompt();
    const withCommerce = layoutGenerationSystemPrompt(["commerce"]);
    expect(promptTypes(base)).not.toContain("ProductGrid");
    expect(promptTypes(withCommerce)).toContain("ProductGrid");
    expect(promptTypes(withCommerce)).toEqual(layoutComponentTypes(["commerce"]));
    expect(withCommerce).not.toContain("- AdminShell");
  });

  it("ships a deterministic dev response that the real validator accepts", () => {
    const proposal = layoutGenerationDevResponse("A community pottery studio page");
    expect(validateLayoutSpec(proposal)).toEqual({ ok: true });
    expect(validateLayoutSpec(proposal, { allowedComponentTypes: layoutComponentTypes() })).toEqual(
      { ok: true },
    );
  });
});
