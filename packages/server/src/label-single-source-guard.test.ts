import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * LAY-06: the editor chrome's copy lived inline in `specs.ts` while every other component's copy lived in
 * `labels.ts`, so the same string had two homes and an edit could land in whichever file its author opened.
 */
describe("one label table", () => {
  const root = new URL("../../layout-defaults/src/", import.meta.url);

  it("keeps the editor shell labels in labels.ts and references them from the spec", () => {
    const labels = readFileSync(new URL("labels.ts", root), "utf8");
    const specs = readFileSync(new URL("specs.ts", root), "utf8");

    expect(labels).toMatch(/export const visualEditorShellLabels = \{/);
    expect(labels).toMatch(/title: "Edit page",/);
    expect(specs).toMatch(/visualEditorShellLabels,/);
    // The inline block is gone: the spec no longer carries that label literal at all.
    expect(specs).not.toMatch(/title: "Edit page",/);
  });

  it("does not declare one component's labels in two modules", () => {
    const labels = readFileSync(new URL("labels.ts", root), "utf8");
    const specs = readFileSync(new URL("specs.ts", root), "utf8");

    const labelKeys = [...labels.matchAll(/^\s{2}([a-zA-Z0-9]+Label):/gm)].map((match) => match[1]);
    const duplicated = labelKeys.filter((key) => new RegExp(`\\b${key}:`).test(specs));

    expect(duplicated).toEqual([]);
  });
});
