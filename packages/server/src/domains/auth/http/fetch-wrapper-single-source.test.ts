import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `AUTH-05` (plan §N): one fetch wrapper in the repo, and its wrapper is `@noname/http`.
 *
 * The regression this guards is quiet: a second `fetchWithTimeout` defined in some domain would compile, pass review by looking familiar, and
 * carry a different default timeout — which is exactly how the delay became unanswerable without opening each call site.
 */
// Tests run from the repo root, so the working directory is the anchor; an __dirname climb is easy to get wrong by one level.
const ROOT = process.cwd();
const SCANNED = ["packages", "scripts"];

function files(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith("."))
      continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files(full, found);
    else if (/\.(?:ts|tsx|mts)$/.test(entry.name)) found.push(full);
  }
  return found;
}

describe("one fetch wrapper", () => {
  // Both repo-wide scans read every source file; under the full parallel suite that IO/CPU work
  // can exceed the global 15s load allowance, so they carry a finite explicit budget.
  it("is defined only in @noname/http", () => {
    const offenders = SCANNED.flatMap((pkg) => files(path.join(ROOT, pkg)))
      .filter(
        (file) => !path.relative(ROOT, file).replaceAll("\\", "/").startsWith("packages/http/"),
      )
      .filter((file) =>
        /(?:export\s+)?(?:async\s+)?function\s+fetchWithTimeout\b/.test(
          fs.readFileSync(file, "utf8"),
        ),
      )
      .map((file) => path.relative(ROOT, file));

    expect(offenders).toEqual([]);
  }, 60_000);

  it("is not re-exported from @noname/auth", () => {
    const barrel = fs.readFileSync(path.join(ROOT, "packages/auth/src/index.ts"), "utf8");

    expect(barrel).not.toMatch(/fetchWithTimeout/);
  });

  it("is imported from the package, not a relative path", () => {
    const offenders = files(path.join(ROOT, "packages"))
      .filter((file) => /from\s+"[^"]*fetch-with-timeout"/.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(ROOT, file));

    expect(offenders).toEqual([]);
  }, 60_000);
});
