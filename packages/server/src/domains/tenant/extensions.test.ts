import { readFileSync } from "node:fs";
import { EXTENSION_CATALOG_SCHEMA_GROUPS } from "@noname/catalog";
import { describe, expect, it } from "vitest";
import { KNOWN_EXTENSION_NAMES, validateExtensionList } from "./extensions";

/**
 * EXT-04: the settings route accepted any `extensions[]`, so an unknown name was written happily and the client
 * silently skipped it — the tenant believed an extension was on.
 */
describe("extension list validation", () => {
  it("accepts known names and returns them sorted without duplicates", () => {
    expect(validateExtensionList(["commerce", "commerce"])).toEqual({
      ok: true,
      extensions: ["commerce"],
    });
    expect(validateExtensionList([])).toEqual({ ok: true, extensions: [] });
    expect(validateExtensionList(undefined)).toEqual({ ok: true, extensions: [] });
  });

  it("rejects an unknown extension name", () => {
    expect(validateExtensionList(["commerce", "marketing"])).toEqual({
      ok: false,
      unknown: ["marketing"],
    });
  });

  it("rejects non-strings instead of coercing them", () => {
    expect(validateExtensionList(["commerce", 42])).toEqual({ ok: false, unknown: ["42"] });
    expect(validateExtensionList("commerce")).toEqual({ ok: false, unknown: [] });
  });

  it("matches the client's extension loaders", () => {
    // The list is server-owned; this guard is what keeps it from drifting away from the loaders the client has.
    const clientIndex = readFileSync(
      new URL("../../../../extensions/src/index.ts", import.meta.url),
      "utf8",
    );
    const loaderBlock = /extensionLoaders: Record<string, ExtensionLoader> = \{([\s\S]*?)\};/.exec(
      clientIndex,
    );
    expect(loaderBlock).not.toBeNull();
    const loaders = [...(loaderBlock?.[1] ?? "").matchAll(/^\s{2}"?([a-z0-9-]+)"?:/gm)].map(
      (match) => match[1],
    );

    expect(loaders.sort()).toEqual([...KNOWN_EXTENSION_NAMES].sort());
  });

  it("maps every known extension to the catalogue groups it contributes", () => {
    // A new first-party extension must add its catalogue vocabulary here too; otherwise the AI layout prompt
    // would still offer the base storefront only while the page renders the extension.
    expect(Object.keys(EXTENSION_CATALOG_SCHEMA_GROUPS).sort()).toEqual(
      [...KNOWN_EXTENSION_NAMES].sort(),
    );
  });
});
