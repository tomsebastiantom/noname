import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function packageJson(path: string): {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
} {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
}

/**
 * `@noname/fixtures` had no stated owner, so "is this a dev dependency or a runtime one?" was answered by
 * whoever edited last. The README is the decision; these assertions keep the dependency placement matching it.
 */
describe("fixtures ownership", () => {
  it("documents the policy", () => {
    const readme = new URL("../README.md", import.meta.url);
    expect(existsSync(readme)).toBe(true);
    const text = readFileSync(readme, "utf8");
    expect(text).toMatch(/devDependencies/);
    expect(text).toMatch(/Not shipped/);
  });

  it("is a dev dependency of the server (tests only)", () => {
    const server = packageJson("../../server/package.json");
    expect(server.devDependencies?.["@noname/fixtures"]).toBe("workspace:*");
    expect(server.dependencies?.["@noname/fixtures"]).toBeUndefined();
  });

  it("is a runtime dependency of the seeder (it writes the fixtures)", () => {
    const seeding = packageJson("../../seeding/package.json");
    expect(seeding.dependencies?.["@noname/fixtures"]).toBe("workspace:*");
  });
});
