import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * CLI-05, the part a unit test can actually see: what the storefront's **static** import graph contains.
 *
 * The finding was that splitting the admin view into a chunk changed nothing, because a static `import` keeps the modules
 * in the initial graph — the chunk is then fetched by every visitor. The row asks for the same evidence in reverse: no
 * admin component is statically reachable from the client entry, and the admin registry is still reachable through the
 * dynamic import that the admin surface uses (so neither path is dead).
 */
const ROOT = process.cwd();
const ENTRY = "packages/client/src/main.tsx";
const ADMIN_REGISTRY = "packages/client/src/admin/registry.ts";
const ADMIN_SURFACE_REGISTRY = "packages/client/src/platform/admin-registry.ts";

/** Static edges only: `from "…"`, bare `import "…"`, and re-exports. A dynamic `import("…")` is deliberately not one. */
const STATIC_SPECIFIER = /(?:from\s+|import\s+)["'](\.[^"']+)["']/g;
const DYNAMIC_SPECIFIER = /import\s*\(\s*["'](\.[^"']+)["']\s*\)/g;

function readSource(file: string): string {
  return fs
    .readFileSync(path.join(ROOT, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

function specifiersOf(file: string, pattern: RegExp): string[] {
  return [...readSource(file).matchAll(pattern)].map((match) => match[1] as string);
}

function resolveSpecifier(fromFile: string, specifier: string): string | null {
  const base = path.resolve(ROOT, path.dirname(fromFile), specifier).split(path.sep).join("/");
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ]) {
    if (/\.tsx?$/.test(candidate) && fs.existsSync(candidate)) {
      return path.relative(ROOT, candidate).split(path.sep).join("/");
    }
  }
  return null;
}

function reachableFrom(entry: string, includeDynamicImports: boolean): Set<string> {
  const reachable = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (reachable.has(file)) continue;
    reachable.add(file);
    const specifiers = specifiersOf(file, STATIC_SPECIFIER);
    if (includeDynamicImports) specifiers.push(...specifiersOf(file, DYNAMIC_SPECIFIER));
    for (const specifier of specifiers) {
      const resolved = resolveSpecifier(file, specifier);
      if (resolved && !reachable.has(resolved)) queue.push(resolved);
    }
  }
  return reachable;
}

describe("the storefront's static graph excludes the admin set", () => {
  const staticGraph = reachableFrom(ENTRY, false);

  it("does not reach any module under src/admin", () => {
    // Not just the component registry: any `src/admin` module in the initial graph gives the `admin` cache group
    // (chunks: "all", one chunk name) an initial parent, which folds the admin components into the eager chunk too.
    const adminModules = [...staticGraph].filter((file) =>
      file.startsWith("packages/client/src/admin/"),
    );
    expect(adminModules).toEqual([]);
  });

  it("does not reach the admin surface's registry composition", () => {
    expect([...staticGraph].filter((file) => file === ADMIN_SURFACE_REGISTRY)).toEqual([]);
  });

  it("keeps the admin path wired: both registries are reachable through the dynamic import", () => {
    const wholeGraph = reachableFrom(ENTRY, true);
    expect(wholeGraph.has(ADMIN_SURFACE_REGISTRY)).toBe(true);
    expect(wholeGraph.has(ADMIN_REGISTRY)).toBe(true);
  });

  it("composes the storefront registry without naming the admin set", () => {
    const source = readSource("packages/client/src/platform/registry.ts");
    expect(source).not.toMatch(/admin\/registry|adminComponents/);
  });
});
