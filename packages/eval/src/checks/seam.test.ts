import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `EVAL-03`: a check observes through the `Observation` seam and nothing else.
 *
 * Without this, a check could `fetch` a URL, import playwright, or open a socket and still compile — the seam would be a convention rather than a
 * boundary, and the same check could not run against a replay or a fixture.
 */
const CHECKS = __dirname;
const FORBIDDEN = [
  /\bfetch\s*\(/,
  /from "playwright"/,
  /from "node:(?:http|https|net|dns)"/,
  /from "@noname\/http"/,
];

function checkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) checkFiles(full, out);
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

describe("checks observe only through the seam", () => {
  it("opens no network route of its own", () => {
    const offenders: string[] = [];
    for (const file of checkFiles(CHECKS)) {
      const text = fs.readFileSync(file, "utf8");
      for (const pattern of FORBIDDEN) {
        if (pattern.test(text)) offenders.push(`${path.relative(CHECKS, file)} matches ${pattern}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
