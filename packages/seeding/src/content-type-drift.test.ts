import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * SEED-04: seeded content types compare the schema digest instead of hand-written field lists. This guard stops a
 * field-set predicate from creeping back.
 */
describe("content-type drift detection", () => {
  const source = readFileSync(new URL("./profiles/platform/index.ts", import.meta.url), "utf8");

  it("derives drift from the schema digest, never from a field list", () => {
    expect(source).not.toMatch(/fieldKeys\.has\(/);
    expect(source).not.toMatch(/oauthOptional/);
    expect(source.match(/schemaDrifted\(/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });

  it("covers every seeded content type", () => {
    for (const name of ["notification_email", "editor_prefs", "auth_provider"]) {
      expect(source).toContain(name);
    }
    expect(source).not.toContain("pageContentType");
  });
});
