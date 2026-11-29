import { readFileSync } from "node:fs";
import { validateLayoutSpec } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import { demoSpec } from "./demo-spec";

describe("demo layout ownership", () => {
  it("lives with the seeder, not in the catalogue package", () => {
    const catalogue = readFileSync(
      new URL("../../../../layout-defaults/src/specs.ts", import.meta.url),
      "utf8",
    );

    expect(catalogue).not.toMatch(/export const demoSpec/);
    expect(demoSpec).toMatchObject({ root: "main" });
  });

  it("is a valid spec under the catalogue validator", () => {
    // The demo layout was never checked where it was written; now the seeder's own spec is validated.
    const validation = validateLayoutSpec(demoSpec);
    if (!validation.ok) throw new Error(validation.issues.join("; "));
  });
});
