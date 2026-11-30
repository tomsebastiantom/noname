import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const files = [
  "packages/signing/src/ed25519.ts",
  "packages/signing/src/keys.ts",
  "packages/server/src/domains/attestation/signing.ts",
  "packages/auth/src/edge-assertion.ts",
];

/**
 * SIG-04: one algorithm identifier. A bare literal in any of these files is how the three spellings appeared.
 */
describe("algorithm name has one home", () => {
  it("declares the literal once and derives everywhere else", () => {
    const offenders = files.filter((path) => {
      const source = readFileSync(
        new URL(`../../${path.replace("packages/", "")}`, import.meta.url),
        "utf8",
      );
      // The definition itself lives in ed25519.ts and the kid prefix (an identifier, not an alg name) in keys.ts.
      if (path.endsWith("signing/src/ed25519.ts")) {
        return (source.match(/export const ED25519 = "Ed25519"/g) ?? []).length !== 1;
      }
      if (path.endsWith("signing/src/keys.ts")) {
        return /algorithm: "Ed25519"/.test(source) || /"ed25519" as const/.test(source);
      }
      return /"Ed25519"|"ed25519"/.test(source);
    });

    expect(offenders).toEqual([]);
  });
});
