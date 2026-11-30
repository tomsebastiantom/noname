import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * EXT-01: a manifest URL used to decide which JavaScript ran on the storefront and in admin, in the platform origin,
 * with the visitor's session available to it. The `marketplace[]` field that carried arbitrary URLs is gone; the only
 * remote left is `private`, which the server derives from the release pointer or the tenant's own build.
 *
 * These assertions are what keep the removed vector removed: a new manifest field that carries a URL has to fail
 * here first.
 */
describe("no manifest URL is executed as code", () => {
  const clientRoot = new URL("../../client/src/", import.meta.url);
  const loader = readFileSync(new URL("catalog-loader.ts", clientRoot), "utf8");

  it("has no marketplace field in the manifest contract", () => {
    const ports = readFileSync(new URL("./domains/tenant/ports.ts", import.meta.url), "utf8");
    expect(ports).not.toMatch(/marketplace/);
    expect(ports).toMatch(/private\?:/);
  });

  it("loads a remote only from the server-resolved private entry", () => {
    // Exactly one call site, fed by `manifest.private`.
    const calls = [...loader.matchAll(/loadRemoteRegistry\(/g)].length;
    expect(calls).toBe(2); // the definition and the one call
    expect(loader).toMatch(/if \(manifest\.private\) \{/);
    expect(loader).not.toMatch(/manifest\.marketplace|entries\[/);
  });

  it("keeps the remote loader behind the extension registry merge", () => {
    // A remote cannot replace platform components: the merge keeps the platform registry on conflict (EXT-03).
    expect(loader).toMatch(/mergeRegistries\(registries\)/);
  });
});
