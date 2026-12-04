import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commerceManifest } from "./manifest";

/**
 * VER-03 item 7, RFC §4 — the manifest is only enforceable if the source agrees with it.
 *
 * Two directions, both cheap and neither caught by the type system:
 *   1. every permission-key literal in the vertical's source is DECLARED by its manifest (a typo, or a key borrowed from another vertical, fails here);
 *   2. every declared permission is REFERENCED somewhere in the vertical (a key nothing uses is dead vocabulary — the same class as an unused config leaf).
 *
 * Static analysis of the source text rather than the type system, because `PermissionName` accepts any vertical key by construction: that widening was the price of
 * letting a vertical declare its own vocabulary, and this guard is what pays it back.
 */

const VERTICAL_DIR = join(import.meta.dirname, "..", "commerce");

/** Every `.ts` file in the vertical, excluding tests: a test may legitimately name a key it asserts about. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith(".ts") && !full.endsWith(".test.ts") ? [full] : [];
  });
}

/** A permission-shaped literal: `namespace:key`, the shape both core keys and vertical keys have. */
const PERMISSION_LITERAL = /["']([a-z][a-z0-9]*:[a-z0-9_]+)["']/g;

function literalsIn(file: string): string[] {
  const source = readFileSync(file, "utf8");
  return [...source.matchAll(PERMISSION_LITERAL)].map((match) => match[1] as string);
}

describe("commerce permission vocabulary matches its manifest (VER-03 §4)", () => {
  const files = sourceFiles(VERTICAL_DIR);
  const declared = new Set<string>(
    commerceManifest.permissions.map((permission) => permission.key),
  );
  // Roles share the namespace shape but are a different vocabulary: only permission keys must appear in the permissions list.
  const roleKeys = new Set<string>(Object.keys(commerceManifest.roles));
  const referenced = new Set<string>(files.flatMap(literalsIn));
  const commerceLiterals = [...referenced].filter(
    (key) => key.startsWith(`${commerceManifest.id}:`) && !roleKeys.has(key),
  );

  it("finds the vertical's sources at all", () => {
    // A guard that scans nothing passes silently; this keeps the other assertions honest.
    expect(files.length).toBeGreaterThan(10);
    expect(commerceLiterals.length).toBeGreaterThan(0);
  });

  it("declares every commerce permission literal its source uses", () => {
    const undeclared = commerceLiterals.filter((key) => !declared.has(key));

    expect(undeclared).toEqual([]);
  });

  it("uses every permission it declares", () => {
    // Dead vocabulary: a declared key nothing references is still assignable, so nothing would ever notice it was useless.
    const unused = [...declared].filter((key) => !referenced.has(key));

    expect(unused).toEqual([]);
  });
});
