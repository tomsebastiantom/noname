import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * SEED-04: three content types had a hand-written drift predicate (each author listing the fields they remembered) and
 * `page` had none, so a field added to its schema never reached an existing tenant. All four now compare the schema
 * digest; this guard stops a field-set predicate from creeping back.
 */
describe("content-type drift detection", () => {
  const source = readFileSync(new URL("./profiles/platform/index.ts", import.meta.url), "utf8");

  it("derives drift from the schema digest, never from a field list", () => {
    expect(source).not.toMatch(/fieldKeys\.has\(/);
    expect(source).not.toMatch(/oauthOptional/);
    expect(source.match(/schemaDrifted\(/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
  });

  it("covers every seeded content type", () => {
    for (const name of ["notification_email", "editor_prefs", "auth_provider", "page"]) {
      expect(source).toContain(name);
    }
  });
});
