import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * SIG-01's premise: the package targets both runtimes, so the byte contract must not depend on `node:` modules.
 * The guard lives in the server package because reading the tree needs Node types.
 */
describe("signing package runtime neutrality", () => {
  it("imports no node: builtins", () => {
    const dir = new URL("../../signing/src/", import.meta.url);
    const offenders = readdirSync(dir)
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .filter((file) => /from\s+"node:/.test(readFileSync(new URL(file, dir), "utf8")));

    expect(offenders).toEqual([]);
  });

  it("exports the byte contract", () => {
    const barrel = readFileSync(new URL("../../signing/src/index.ts", import.meta.url), "utf8");
    expect(barrel).toMatch(/canonicalizeJson/);
    expect(barrel).toMatch(/dssePae/);
    expect(barrel).toMatch(/DSSE_PAYLOAD_TYPE/);
  });
});
