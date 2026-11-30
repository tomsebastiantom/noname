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

  it("parses the schema response in the page loader", () => {
    expect(loader).toMatch(/edgeSchemaResponseSchema\.parse\(/);
    expect(loader).not.toMatch(/as Promise<\{ data\?: EdgeSchemaResponse \}>/);
  });

  it("parses the schema response in the admin panel prefetch", () => {
    expect(prefetch).toMatch(/edgeSchemaResponseSchema\.safeParse\(/);
    expect(prefetch).not.toMatch(/as \{ data\?: EdgeSchemaResponse \}/);
  });

  it("has a parsing entry point on the transport", () => {
    expect(loader.length).toBeGreaterThan(0);
    const api = readFileSync(new URL("../lib/api.ts", import.meta.url), "utf8");
    expect(api).toMatch(/export async function apiFetchDataParsed/);
  });
});
