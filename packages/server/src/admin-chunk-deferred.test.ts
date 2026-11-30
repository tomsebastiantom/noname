import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * CLI-05: the admin surface was split into its own chunk but **statically imported**, so every storefront visitor still
 * fetched it. The chunk existing is not the same as it being deferred.
 */
describe("admin surface is deferred", () => {
  const main = readFileSync("packages/client/src/main.tsx", "utf8");

  it("does not statically import the admin view", () => {
    expect(main).not.toMatch(/^import \{[^}]*AdminPlatformView[^}]*\} from/m);
  });

  it("loads it through a dynamic import", () => {
    expect(main).toMatch(/lazy\(\(\) =>\s*import\("\.\/platform\/admin-platform-view"\)/);
  });

  it("renders it behind a Suspense boundary", () => {
    // A lazy component with no boundary throws on first render; the surface boundary added for CLI-08 is not a
    // Suspense owner.
    expect(main).toMatch(/<Suspense[\s\S]*?\{mainContent\}\s*<\/Suspense>/);
  });
});
