import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * CLI-10: the admin screen mounted two json-render stores — the shell's and the panel's — so shell state could not be
 * written by a panel and the page title had to be copied from the panel spec into the shell props.
 */
describe("one store per admin screen", () => {
  const view = readFileSync("packages/client/src/platform/admin-platform-view.tsx", "utf8");
  const shell = readFileSync("packages/client/src/platform/catalog-ui-shell.tsx", "utf8");

  it("the panel renders on the shell's store", () => {
    expect(view).toMatch(/store=\{shellStore\}/);
    expect(view).toMatch(/<CatalogUiShell[\s\S]*?store=\{store\}/);
  });

  it("the shell accepts a store instead of always creating one", () => {
    expect(shell).toMatch(/store\?:/);
    expect(shell).toMatch(/const store = providedStore \?\? createdStore;/);
  });
});
