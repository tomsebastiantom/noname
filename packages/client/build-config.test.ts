import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const config = readFileSync(new URL("./rspack.config.mjs", import.meta.url), "utf8");

describe("client production build", () => {
  it("does not publish source maps to visitors", () => {
    // "source-map" in production served the full source tree to every browser.
    expect(config).toMatch(/devtool: isDev \? "[^"]+" : false,/);
    expect(config).not.toMatch(/devtool: isDev \? [^:]+: "source-map"/);
  });

  it("splits the admin surface into its own chunk", () => {
    expect(config).toMatch(/admin: \{/);
    expect(config).toMatch(/test: \/\[\\\\\/\]src\[\\\\\/\]admin\[\\\\\/\]\//);
  });

  it("keeps the editor chunks async so the storefront does not download them", () => {
    expect(config).toMatch(/editorVendor: \{[\s\S]*?chunks: "async"/);
  });
});
