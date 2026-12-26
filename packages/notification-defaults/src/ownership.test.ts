import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function packageJson(path: string): {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
} {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
}

/**
 * Fixture placement (D-034): notification defaults are a **runtime** shared package, not test-only
 * fixtures and not seeding's private data. Both the server provisioning step and the demo seeder must
 * resolve the same package, and the server must not reach into seeding for it.
 */
describe("notification defaults ownership", () => {
  it("is a runtime dependency of the server (provisioning) and the seeder (demo profile)", () => {
    const server = packageJson("../../server/package.json");
    const seeding = packageJson("../../seeding/package.json");
    expect(server.dependencies?.["@noname/notification-defaults"]).toBe("workspace:*");
    expect(seeding.dependencies?.["@noname/notification-defaults"]).toBe("workspace:*");
    expect(server.dependencies?.["@noname/seeding"]).toBeUndefined();
  });

  it("keeps test/demo fixture imports out of the server runtime manifest", () => {
    const server = packageJson("../../server/package.json");
    expect(server.devDependencies?.["@noname/fixtures"]).toBe("workspace:*");
    expect(server.dependencies?.["@noname/fixtures"]).toBeUndefined();
  });
});
