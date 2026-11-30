import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * SRV-C-07: `shared/` is the layer every domain depends on, and it imported upward into `domains/` — including an
 * adapter, so importing `shared/metrics` loaded a ClickHouse client and the package graph carried a cycle. Type-only
 * imports are erased by the compiler and are not part of the runtime cycle; tests are excluded (a shared test may
 * import the domain it asserts about).
 */
describe("platform does not import domains at runtime", () => {
  it("has no value import of ../domains in non-test sources", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles("packages/server/src/platform")) {
      if (file.endsWith(".test.ts")) continue;
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(
        /^import\s+(?!type\b)([^;]+?)\s+from\s+"(\.\.\/domains\/[^"]+)"/gm,
      )) {
        offenders.push(`${file} → ${match[2]}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
      continue;
    }
    if (path.endsWith(".ts")) out.push(path);
  }
  return out;
}
