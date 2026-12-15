import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The client bundle must transpile every workspace package whose **source** it imports.
 *
 * LAY-06 made `@noname/layout-defaults` a value import for the first time (the `home` key constant). The package was missing from
 * `rspack.config.mjs`'s `include` list, so the bundler parsed its TypeScript as JavaScript and the whole client failed to build — while
 * `tsc`, biome and the full test suite all stayed green, because none of them bundle. The browser is what caught it.
 *
 * This guard closes that hole: any `@noname/*` package the client imports must either be listed in the include list or be types-only, and
 * the list is checked against the client's actual imports rather than maintained by hope.
 */
const ROOT = path.resolve(__dirname, "../../..");
const CLIENT_SRC = path.join(ROOT, "packages/client/src");

function files(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files(full, found);
    else if (/\.(?:ts|tsx)$/.test(entry.name) && !/\.test\.[tj]sx?$/.test(entry.name))
      found.push(full);
  }
  return found;
}

/** `@noname/x` packages imported by the client, from `import … from "@noname/x"` (value or type). */
function importedWorkspacePackages(): Set<string> {
  const packages = new Set<string>();
  for (const file of files(CLIENT_SRC)) {
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(/from\s+"(@noname\/[a-z0-9-]+)"/g)) {
      packages.add(match[1] as string);
    }
  }
  return packages;
}

/**
 * Packages that ship compiled output rather than source, so the bundler must not transpile them.
 * `@noname/browser-sdk` publishes a built bundle; adding it to the include list would double-compile it.
 */
const COMPILED_PACKAGES = new Set(["@noname/browser-sdk"]);

/**
 * Packages included for a **transitive** reason: `@noname/auth` re-exports the edge assertion, which imports `@noname/signing`, so the
 * bundler meets that source without the client importing it directly. The config says so at the include site.
 */
const TRANSITIVE_PACKAGES = new Set([
  "@noname/signing",
  // `@noname/extensions` imports the commerce permission keys from `@noname/verticals/commerce/manifest`
  // so the extension admin panel and the vertical manifest share one vocabulary.
  "@noname/verticals",
]);

/** Packages the bundler is configured to transpile from source. */
function transpiledPackages(): Set<string> {
  const config = fs.readFileSync(path.join(ROOT, "packages/client/rspack.config.mjs"), "utf8");
  const included = new Set<string>();
  for (const match of config.matchAll(/join\(dir,\s*"\.\.\/([a-z0-9-]+)\/src"\)/g)) {
    included.add(`@noname/${match[1]}`);
  }
  return included;
}

describe("client bundle coverage", () => {
  it("transpiles every workspace package the client imports", () => {
    const imported = importedWorkspacePackages();
    const transpiled = transpiledPackages();
    const missing = [...imported]
      .filter((name) => !COMPILED_PACKAGES.has(name))
      .filter((name) => !transpiled.has(name))
      .sort();

    expect(missing).toEqual([]);
  });

  it("does not list a package the client never imports", () => {
    const imported = importedWorkspacePackages();
    const stale = [...transpiledPackages()]
      .filter((name) => !TRANSITIVE_PACKAGES.has(name))
      .filter((name) => !imported.has(name))
      .sort();
    // The list may not carry a package the client stopped importing either — that is how it drifted before.

    expect(stale).toEqual([]);
  });
});
