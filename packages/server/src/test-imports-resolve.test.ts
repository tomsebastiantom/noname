import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * SRV-C-08 fallout, task 3 of the review: **a test-only import that points at nothing is invisible to every gate we have.**
 *
 * `packages/server/tsconfig.json` excludes `src/**\/*.test.ts`, and vitest erases `import type`, so `s3-presign.test.ts` imported
 * `../../../platform/r2` — a path that resolves to `packages/platform/r2`, which has never existed — and nothing noticed until a directory
 * move rewrote it by hand. The repo does have `typecheck:test`, but it is not part of `verify` and is red with ten pre-existing errors, so it
 * cannot gate anything yet.
 *
 * This is the cheap half of that insurance: every relative specifier in a test file must resolve to a file that exists. It does not typecheck
 * tests — it only proves the paths are real, which is exactly the class that slipped through, and it runs in a second.
 */
const ROOT = resolve(import.meta.dirname, "../../..");
const TEST_DIRS = [
  "packages/server/src",
  "packages/client/src",
  "packages/documents/src",
  "packages/auth/src",
];

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(path));
      continue;
    }
    if (/\.test\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

/** Relative specifiers only: a package import is resolved by the package manager, not by us. */
const RELATIVE_SPECIFIER = /from\s+"(\.{1,2}\/[^"]+)"/g;

function resolves(fromFile: string, specifier: string): boolean {
  const base = resolve(dirname(fromFile), specifier);
  // A specifier may point at a file, or at a directory's index, or at a `.js` that is written `.ts` — all three are legitimate here.
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.d.ts`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
    base.replace(/\.js$/, ".ts"),
  ];
  return candidates.some((candidate) => {
    try {
      // `throwIfNoEntry` avoids an exception for every missing candidate on Windows, where the original
      // `statSync` + catch loop took longer than the test timeout (the guard itself never failed).
      return statSync(candidate, { throwIfNoEntry: false })?.isFile() === true;
    } catch {
      return false;
    }
  });
}

describe("test files import paths that exist", () => {
  it("has no relative specifier pointing at a nonexistent file", () => {
    const broken: string[] = [];
    for (const dir of TEST_DIRS) {
      for (const file of walk(resolve(ROOT, dir))) {
        const source = readFileSync(file, "utf8");
        for (const match of source.matchAll(RELATIVE_SPECIFIER)) {
          const specifier = match[1] as string;
          if (!resolves(file, specifier)) {
            broken.push(`${file.slice(ROOT.length + 1)} → ${specifier}`);
          }
        }
      }
    }

    // A real finding, not a style rule: this is how a type-only import survived pointing at nothing.
    expect(broken).toEqual([]);
  }, 60_000);
});
