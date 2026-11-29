import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The package's entry points are its contract. It used to declare a `"."` export whose module was
 * `export {};` — an importable path that exported nothing, so `import ... from "@noname/fixtures"` compiled
 * and silently did nothing. The real surface is `./notifications`.
 */
describe("@noname/fixtures package surface", () => {
  it("exports only the modules that exist and carry data", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      exports: Record<string, string>;
    };

    expect(Object.keys(pkg.exports)).toEqual(["./notifications"]);
    for (const target of Object.values(pkg.exports)) {
      expect(existsSync(new URL(`../${target.replace("./", "")}`, import.meta.url))).toBe(true);
    }
  });

  it("has no empty root module", () => {
    expect(existsSync(new URL("./index.ts", import.meta.url))).toBe(false);
  });
});
