import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The auth domain is a utility library *and* an adapter hub (SRV-ID-05). This assertion pins the part that was
 * fixed: its public barrel must not re-export a ZITADEL adapter. Seeding reaches the adapter through the
 * dedicated `server/src/seed.ts` surface, not through the domain's public API.
 */
describe("auth domain surface", () => {
  it("does not re-export adapters from the domain barrel", () => {
    const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");

    // The composition factory (createAuthorization) is the domain's wiring entry and stays. A concrete
    // ZITADEL adapter export is the leak this finding named.
    expect(source).not.toMatch(/export .* from "\.\/adapters\/zitadel[/]/);
    expect(source).not.toMatch(/loginWithCredentials/);
  });
});
