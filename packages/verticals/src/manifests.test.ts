import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { isVerticalRole, registeredVerticalRolePermissions } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { ALL_VERTICAL_MANIFESTS, registerAllVerticalManifests } from "./manifests";

/**
 * D-001c — one registration list, and it covers every vertical the package ships.
 *
 * The registry is per process, and every process that names a vertical's vocabulary has to populate it:
 * the origin, the edge, the eval validator. Three hand-written lists is how the edge's copy went missing
 * (a missing registration silently drops the role key instead of failing), so the list lives in
 * `manifests.ts` and this guard proves it is complete rather than trusting the reader to remember.
 *
 * Convention enforced here: each vertical keeps its manifest in `src/<vertical>/manifest.ts` and the
 * manifest's `id` is that directory name. A new vertical that forgets the list fails this test, and so
 * does a listed id with no manifest directory.
 */

const SRC = import.meta.dirname;

function verticalsWithManifest(srcDir: string): string[] {
  return readdirSync(srcDir)
    .filter((entry) => statSync(join(srcDir, entry)).isDirectory())
    .filter((entry) => readdirSync(join(srcDir, entry)).includes("manifest.ts"))
    .map((entry) => entry);
}

describe("one registration list for every vertical (D-001c)", () => {
  it("lists exactly the verticals that ship a manifest", () => {
    const onDisk = verticalsWithManifest(SRC).sort();
    const listed = ALL_VERTICAL_MANIFESTS.map((manifest) => manifest.id).sort();

    // A guard that scans nothing passes silently; keep it honest.
    expect(onDisk.length).toBeGreaterThan(0);
    expect(listed).toEqual(onDisk);
  });

  it("makes every declared role key registrable, so the edge filter can carry it", () => {
    registerAllVerticalManifests();

    for (const manifest of ALL_VERTICAL_MANIFESTS) {
      for (const role of Object.keys(manifest.roles)) {
        expect(isVerticalRole(role)).toBe(true);
      }
    }
    // The list is the whole vocabulary: nothing else is registered in this process.
    expect(Object.keys(registeredVerticalRolePermissions()).sort()).toEqual(
      ALL_VERTICAL_MANIFESTS.flatMap((manifest) => Object.keys(manifest.roles)).sort(),
    );
  });
});
