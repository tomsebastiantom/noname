import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * CON-01: the contract schema must run at the boundary. These two edge consumers were the first migrated; a
 * regression here would silently reintroduce `as EdgeSchemaResponse`.
 */
describe("edge responses are parsed, not cast", () => {
  const loader = readFileSync(
    new URL("../platform/use-app-page-loader.ts", import.meta.url),
    "utf8",
  );
  const prefetch = readFileSync(
    new URL("../platform/admin-panel-prefetch.ts", import.meta.url),
    "utf8",
  );
  const manifest = readFileSync(
    new URL("../platform/admin-manifest.ts", import.meta.url),
    "utf8",
  );

  it("parses the schema response in the page loader", () => {
    expect(loader).toMatch(/edgeSchemaResponseSchema\.parse\(/);
    expect(loader).not.toMatch(/as Promise<\{ data\?: EdgeSchemaResponse \}>/);
  });

  it("parses the admin manifest before the panel prefetch reads it", () => {
    // The prefetch no longer fetches an edge schema; its panel comes from the manifest whose
    // response is validated at the boundary in admin-manifest.
    expect(manifest).toMatch(/adminManifestSchema\.safeParse\(/);
    expect(prefetch).not.toMatch(/edgeSchemaResponseSchema/);
    expect(prefetch).not.toMatch(/as \{ data\?: EdgeSchemaResponse \}/);
    expect(prefetch).toMatch(/adminPanelSpecForRender\(/);
  });

  it("has a parsing entry point on the transport", () => {
    expect(loader.length).toBeGreaterThan(0);
    const api = readFileSync(new URL("../lib/api.ts", import.meta.url), "utf8");
    expect(api).toMatch(/export async function apiFetchDataParsed/);
  });
});
