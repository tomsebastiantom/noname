import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `SRV-C-06` step 0: freeze module-scope mutable state before the cleanup round.
 *
 * The finding counted 44 module-scope `let` declarations and called it growth. Measured here at column zero (a `let` indented inside a function is
 * not module state), the number is **35**. This is a ratchet, not a fix: it passes today and fails when a new package-level `let` appears, so the
 * big structural rounds cannot quietly add global state while they run. Shrink the number as modules convert to injected state; never raise it.
 */
const SERVER_SRC = path.resolve(__dirname);

/** Measured 2026-12-02. Lower it as modules convert; never raise it. */
const MODULE_STATE = 27;

function files(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files(full, found);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) found.push(full);
  }
  return found;
}

describe("module-scope mutable state", () => {
  it("does not grow", () => {
    const offenders: { file: string; count: number }[] = [];
    for (const file of files(SERVER_SRC)) {
      const matches = fs.readFileSync(file, "utf8").match(/^(?:export )?let [A-Za-z_$]/gm) ?? [];
      if (matches.length > 0) {
        offenders.push({
          file: path.relative(SERVER_SRC, file).replaceAll("\\", "/"),
          count: matches.length,
        });
      }
    }

    const total = offenders.reduce((sum, entry) => sum + entry.count, 0);
    // The message names the files, so a failure points at the new global instead of only the delta.
    const detail = offenders
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)
      .map((entry) => `${entry.file}=${entry.count}`)
      .join(", ");
    expect(`${total} (largest: ${detail})`).toBe(`${MODULE_STATE} (largest: ${detail})`);
  });
});
