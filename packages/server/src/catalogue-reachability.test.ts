import fs, { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * CAT-09: a dead 134-line catalogue sat inside the client with its own `defineCatalog`, drifted from the live schemas,
 * and nothing could notice because a module that nobody imports is not an error. This walks the import graph from each
 * package's entry points and fails for a catalogue-shaped module that cannot be reached.
 */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
      continue;
    }
    if (/\.(ts|tsx)$/.test(path) && !path.endsWith(".test.ts") && !path.endsWith(".test.tsx")) {
      out.push(path.split("\\").join("/"));
    }
  }
  return out;
}

function specifiersOf(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const matches = [
    ...source.matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)"/g),
    ...source.matchAll(/import\s*\(\s*"(\.[^"]+)"/g),
  ].map((match) => match[1]);
  return matches;
}

function resolveSpecifier(fromFile: string, specifier: string): string | null {
  const base = join(fromFile, "..", specifier).split("\\").join("/");
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ]) {
    if (candidate.endsWith(".ts") || candidate.endsWith(".tsx")) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

describe("no unreachable catalogue module", () => {
  it("reaches every catalogue-shaped module from a package entry point", () => {
    const roots = ["packages/client/src", "packages/catalog/src"];
    const entries = ["packages/client/src/main.tsx", "packages/catalog/src/index.ts"];

    const reachable = new Set<string>();
    const queue = [...entries.filter((entry) => fs.existsSync(entry))];

    while (queue.length > 0) {
      const file = queue.pop();
      if (!file || reachable.has(file)) continue;
      reachable.add(file);
      for (const specifier of specifiersOf(file)) {
        const resolved = resolveSpecifier(file, specifier);
        if (resolved && !reachable.has(resolved)) queue.push(resolved);
      }
    }

    const catalogueShaped = roots
      .flatMap((root) => sourceFiles(root))
      .filter((file) => /catalog[^/]*\.tsx?$|schemas\.ts$/.test(file));

    expect(catalogueShaped.length).toBeGreaterThan(0);
    const orphans = catalogueShaped
      .filter((file) => !reachable.has(file))
      .map((file) => relative(".", file));

    expect(orphans).toEqual([]);
  });
});
