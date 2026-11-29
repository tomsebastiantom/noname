import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The seeder uses the shared `specProps`, which rejects a key present in both config and labels (the old
 * private copy silently let labels win). Importing the profile builds every spec, so the import proves the
 * seeder's specs satisfy the flat-props contract; the source assertions prove there is only one owner.
 */
describe("seeding specs satisfy the shared props contract", () => {
  it("uses the shared specProps and keeps no private copy", () => {
    const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");

    expect(source).toMatch(/import \{[^}]*specProps[^}]*\} from "@noname\/documents"/);
    expect(source).not.toMatch(/function specProps/);
  });

  it("builds the commerce profile without duplicate props", async () => {
    const module = await import("./index");

    expect(module).toBeDefined();
  });
});
